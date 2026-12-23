/*!
 * Daggerheart: Store
 * 2025 https://github.com/brunocalado
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License version 3.
 */

/**
 * Query-based inter-client communication for the Daggerheart Store.
 * Everything that writes the Party Actor (stock, funds, negotiation) runs on the active GM's
 * client, through Foundry's CONFIG.queries.
 *
 * Handlers are registered on every client, by module.js on `init`: Foundry refuses to send a
 * query whose name the sender does not know. Only a GM's client runs their body.
 */

import { StockManager } from "./stock-manager.js";
import { getPartyActor, deductGold, addGold, getActorWealth, removeOneUnit } from "./store-utils.js";
import { MODULE_ID, NEGOTIATION_FLAG_KEY, NEGOTIATION_STAGES } from "./store-constants.js";

/**
 * Runs a query on the active GM's client, which may be this one. With two GMs connected everything
 * still runs on the same client, so the queues in this file are enough to keep writes apart.
 * @param {string} name - Query name, without the module prefix
 * @param {object} [data] - JSON-serializable query data
 * @returns {Promise<{ok: boolean, reason?: string}>}
 */
async function callGM(name, data = {}) {
    const gm = game.users.activeGM;
    if (!gm) return { ok: false, reason: "no_gm" };
    try {
        if (gm.isSelf) return await CONFIG.queries[`${MODULE_ID}.${name}`](data, { user: game.user });
        return await gm.query(`${MODULE_ID}.${name}`, data, { timeout: 15000 });
    } catch (err) {
        console.error(`${MODULE_ID} | Query "${name}" failed:`, err);
        return { ok: false, reason: "query_failed" };
    }
}

/**
 * Registers a handler that only a GM's client answers: a player can address a query to anyone.
 * @param {string} name - Query name, without the module prefix
 * @param {(data: object, context: {user: User}) => Promise<object>} handler - `context.user` is
 *   the sender, as reported by the server
 */
function registerGMQuery(name, handler) {
    CONFIG.queries[`${MODULE_ID}.${name}`] = (data, context) =>
        game.user.isGM ? handler(data, context) : { ok: false, reason: "not_gm" };
}

// One write at a time. Two requests that both read a number before either writes it would lose one
// of the two changes.
const stockQueue = new foundry.utils.Semaphore(1);
const fundsQueue = new foundry.utils.Semaphore(1);

// Zero is valid: a cheap item can sell for nothing once the sell ratio is applied.
const isAmount = value => Number.isInteger(value) && value >= 0;

/**
 * Adds one unit to an item's stock, or takes one out.
 * @param {string} uuid - Item UUID
 * @param {1|-1} delta
 * @returns {Promise<{ok: boolean, tracked?: boolean, reason?: string}>} `tracked` is false when
 *   the item has no limit, so nothing was counted
 */
async function changeStock(uuid, delta) {
    const party = getPartyActor();
    if (!party || !StockManager.isStockEnabled()) return { ok: true, tracked: false };

    const stockKey = StockManager.getStockKey();
    const stock = party.getFlag(MODULE_ID, stockKey) ?? {};
    const key = StockManager.sanitizeKey(uuid);
    const stockpile = stock.items?.[key]?.stockpile;
    if (stockpile?.u || (!stockpile && delta < 0)) return { ok: true, tracked: false };

    const quantity = (stockpile?.q ?? 0) + delta;
    if (quantity < 0) return { ok: false, reason: "out_of_stock" };

    const path = `flags.${MODULE_ID}.${stockKey}`;
    await party.update({
        // An item sold to the store without a stock entry gets one, limited to what was sold.
        ...(stockpile
            ? { [`${path}.items.${key}.stockpile.q`]: quantity }
            : { [`${path}.items.${key}`]: { stockpile: { q: quantity, r: 0, u: false } } }),
        [`${path}.version`]: (stock.version || 1) + 1
    });
    return { ok: true, tracked: true };
}

/**
 * Registers all query handlers in CONFIG.queries.
 * Must be called during the `init` hook on every client.
 */
export function registerQueryHandlers() {
    // --- Stock ---
    registerGMQuery("decrementStock", ({ uuid }) => stockQueue.add(changeStock, uuid, -1));
    registerGMQuery("incrementStock", ({ uuid }) => stockQueue.add(changeStock, uuid, 1));

    // --- Party Funds ---
    // The actor is never taken from the message: the sender could name any actor in the world.
    registerGMQuery("depositToParty", ({ amount }) => fundsQueue.add(async () => {
        const party = getPartyActor();
        if (!party) return { ok: false, reason: "no_party_actor" };
        if (!isAmount(amount)) return { ok: false, reason: "invalid_amount" };
        await addGold(party, amount);
        return { ok: true };
    }));

    registerGMQuery("withdrawFromParty", ({ amount }) => fundsQueue.add(async () => {
        const party = getPartyActor();
        if (!party) return { ok: false, reason: "no_party_actor" };
        if (!isAmount(amount)) return { ok: false, reason: "invalid_amount" };
        if (getActorWealth(party) < amount) return { ok: false, reason: "insufficient_funds" };
        await deductGold(party, amount);
        return { ok: true };
    }));

    // --- Party Inventory: Sell ---
    // Removes one unit of an item from the Party Actor and credits the sale price to the
    // party's own wealth (not the selling player's).
    registerGMQuery("sellFromParty", ({ itemId, amount }, { user }) => fundsQueue.add(async () => {
        const party = getPartyActor();
        if (!party) return { ok: false, reason: "no_party_actor" };
        if (!party.testUserPermission(user, "OWNER")) return { ok: false, reason: "not_owner" };
        if (!isAmount(amount)) return { ok: false, reason: "invalid_amount" };
        if (!await removeOneUnit(party.items.get(itemId))) return { ok: false, reason: "item_not_found" };
        await addGold(party, amount);
        return { ok: true };
    }));

    // --- Negotiation: Start ---
    // Player initiates a price negotiation. Checks the global lock and writes
    // the initial negotiation state to the Party Actor flags.
    registerGMQuery("startNegotiation", async ({ playerId, playerName, itemUuid, itemId, itemName, basePrice, type, itemSource, playerOffer }) => {
        if (!game.settings.get(MODULE_ID, "negotiationsEnabled"))
            return { ok: false, reason: "disabled" };

        const partyActor = getPartyActor();
        if (!partyActor) return { ok: false, reason: "no_party_actor" };

        const existing = partyActor.getFlag(MODULE_ID, NEGOTIATION_FLAG_KEY);
        if (existing?.active && existing.playerId !== playerId)
            return { ok: false, reason: "negotiation_locked" };

        await partyActor.setFlag(MODULE_ID, NEGOTIATION_FLAG_KEY, {
            active:      true,
            playerId,
            playerName,
            itemUuid,
            itemId:      itemId ?? null,
            itemName,
            basePrice,
            type,
            // "personal" (default) deletes from the player's own character on accept;
            // "party" deletes from the Party Actor via the sellFromParty query instead.
            itemSource:  itemSource ?? "personal",
            playerOffer,
            gmCounter:   null,
            agreedPrice: null,
            stage:       NEGOTIATION_STAGES.PENDING_GM
        });
        return { ok: true };
    });

    // --- Negotiation: GM Respond ---
    // Handles all GM-side responses (counter, accept, reject) and the
    // player's final offer submission, which routes through the GM for the write.
    registerGMQuery("gmRespondNeg", async ({ action, value }) => {
        const partyActor = getPartyActor();
        if (!partyActor) return { ok: false, reason: "no_party_actor" };

        const flag = partyActor.getFlag(MODULE_ID, NEGOTIATION_FLAG_KEY);
        if (!flag?.active) return { ok: false, reason: "no_active_negotiation" };

        switch (action) {
            case "counter":
                await partyActor.setFlag(MODULE_ID, NEGOTIATION_FLAG_KEY, {
                    ...flag,
                    gmCounter: value,
                    stage:     NEGOTIATION_STAGES.PENDING_PLAYER
                });
                break;

            case "accept": {
                // agreedPrice: use player's offer at PENDING_GM or PENDING_GM_FINAL,
                // or the GM's own counter if accepting that.
                const agreedPrice = (flag.stage === NEGOTIATION_STAGES.PENDING_GM || flag.stage === NEGOTIATION_STAGES.PENDING_GM_FINAL)
                    ? flag.playerOffer
                    : flag.gmCounter;

                // A buy is paid from the player's own funds — block finalizing the
                // purchase if they can no longer cover the agreed price.
                if (flag.type === "buy") {
                    const playerActor = game.users.get(flag.playerId)?.character;
                    if (playerActor && getActorWealth(playerActor) < agreedPrice) {
                        return { ok: false, reason: "insufficient_funds" };
                    }
                }

                await partyActor.setFlag(MODULE_ID, NEGOTIATION_FLAG_KEY, {
                    ...flag,
                    agreedPrice,
                    stage: NEGOTIATION_STAGES.ACCEPTED
                });
                break;
            }

            case "reject":
                // Only valid at PENDING_GM_FINAL; signals definitive refusal.
                await partyActor.setFlag(MODULE_ID, NEGOTIATION_FLAG_KEY, {
                    ...flag,
                    active: false,
                    stage:  NEGOTIATION_STAGES.CANCELLED
                });
                await partyActor.unsetFlag(MODULE_ID, NEGOTIATION_FLAG_KEY);
                break;

            case "submitFinal":
                // Routed from the player through here so the GM client writes the flag.
                await partyActor.setFlag(MODULE_ID, NEGOTIATION_FLAG_KEY, {
                    ...flag,
                    playerOffer: value,
                    stage:       NEGOTIATION_STAGES.PENDING_GM_FINAL
                });
                break;

            default:
                return { ok: false, reason: "unknown_action" };
        }
        return { ok: true };
    });

    // --- Negotiation: Cancel ---
    // Clears the active negotiation flag. Called by the player on close,
    // by the GM's force-cancel button, and after purchase execution completes.
    registerGMQuery("cancelNegotiation", async () => {
        const partyActor = getPartyActor();
        if (!partyActor) return { ok: false, reason: "no_party_actor" };

        const flag = partyActor.getFlag(MODULE_ID, NEGOTIATION_FLAG_KEY);
        if (!flag?.active) return { ok: true }; // idempotent

        // Set inactive first so listeners detect stage: CANCELLED before the key is removed.
        await partyActor.setFlag(MODULE_ID, NEGOTIATION_FLAG_KEY, {
            ...flag,
            active: false,
            stage:  NEGOTIATION_STAGES.CANCELLED
        });
        await partyActor.unsetFlag(MODULE_ID, NEGOTIATION_FLAG_KEY);
        return { ok: true };
    });
}

// ---------------------------------------------------------------
// Callers — each resolves to the handler's answer, or to a `reason` of "no_gm" or "query_failed"
// ---------------------------------------------------------------

/** Takes one unit of an item out of the store's stock. */
export const queryDecrementStock = uuid => callGM("decrementStock", { uuid });

/** Puts one unit of an item back into the store's stock. */
export const queryIncrementStock = uuid => callGM("incrementStock", { uuid });

/** Adds gold to the Party Actor. */
export const queryDepositToParty = amount => callGM("depositToParty", { amount });

/** Takes gold from the Party Actor. The balance is checked on the GM's side. */
export const queryWithdrawFromParty = amount => callGM("withdrawFromParty", { amount });

/** Removes one unit of an item from the Party Actor and credits the party with `amount`. */
export const querySellFromParty = (itemId, amount) => callGM("sellFromParty", { itemId, amount });

/**
 * Starts a price negotiation.
 * @param {{ playerId: string, playerName: string, itemUuid: string, itemId: string|null,
 *           itemName: string, basePrice: number, type: string, itemSource?: string,
 *           playerOffer: number }} params
 */
export const queryStartNegotiation = params => callGM("startNegotiation", params);

/**
 * Sends a move in the negotiation in progress.
 * @param {string} action - "counter" | "accept" | "reject" | "submitFinal"
 * @param {number|null} [value] - The offer or counter value (required for counter/submitFinal)
 */
export const queryGMRespondNeg = (action, value = null) => callGM("gmRespondNeg", { action, value });

/** Player submits their final offer after receiving a GM counter-proposal. */
export const querySubmitFinalOffer = finalOffer => queryGMRespondNeg("submitFinal", finalOffer);

/** Player accepts the GM's counter-proposal. */
export const queryAcceptCounter = agreedPrice => queryGMRespondNeg("accept", agreedPrice);

/** Cancels the negotiation in progress. Safe to call when there is none. */
export const queryCancelNegotiation = () => callGM("cancelNegotiation");
