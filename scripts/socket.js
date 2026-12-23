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
import { deductGold, addGold, getActorWealth, removeOneUnit } from "./store-utils.js";
import { MODULE_ID, NEGOTIATION_FLAG_KEY, NEGOTIATION_STAGES } from "./store-constants.js";

/**
 * Runs a query on the active GM's client, which may be this one. With two GMs connected everything
 * still runs on the same client, so no other client writes the same data at the same time.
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

/**
 * Registers all query handlers in CONFIG.queries.
 * Must be called during the `init` hook on every client.
 */
export function registerQueryHandlers() {
    // --- Stock: Decrement (buy) ---
    registerGMQuery("decrementStock", async ({ uuid, amount }) => {
        const actor = StockManager.getStoreActor();
        if (!actor) return { ok: true };

        if (!StockManager.isStockEnabled()) return { ok: true };

        const key = StockManager.sanitizeKey(uuid);
        const stockKey = StockManager.getStockKey();
        const stockData = actor.getFlag(MODULE_ID, `${stockKey}.items`) || {};
        const itemStock = stockData[key];

        if (!itemStock?.stockpile || itemStock.stockpile.u) return { ok: true };

        const currentQty = itemStock.stockpile.q ?? 0;
        if (currentQty < amount) return { ok: false, reason: "out_of_stock" };

        stockData[key].stockpile.q = currentQty - amount;
        const version = actor.getFlag(MODULE_ID, `${stockKey}.version`) || 1;

        await actor.update({
            [`flags.${MODULE_ID}.${stockKey}.items`]: stockData,
            [`flags.${MODULE_ID}.${stockKey}.version`]: version + 1
        });
        return { ok: true };
    });

    // --- Stock: Increment (sell) ---
    registerGMQuery("incrementStock", async ({ uuid, amount }) => {
        const actor = StockManager.getStoreActor();
        if (!actor) return { ok: true };

        if (!StockManager.isStockEnabled()) return { ok: true };

        const key = StockManager.sanitizeKey(uuid);
        const stockKey = StockManager.getStockKey();
        const stockData = actor.getFlag(MODULE_ID, `${stockKey}.items`) || {};
        const itemStock = stockData[key];

        if (itemStock?.stockpile?.u) return { ok: true };

        const currentQty = itemStock?.stockpile?.q;

        if (currentQty === null || currentQty === undefined) {
            stockData[key] = { stockpile: { q: amount, r: 0, u: false } };
        } else {
            stockData[key].stockpile.q = currentQty + amount;
        }

        const version = actor.getFlag(MODULE_ID, `${stockKey}.version`) || 1;
        await actor.update({
            [`flags.${MODULE_ID}.${stockKey}.items`]: stockData,
            [`flags.${MODULE_ID}.${stockKey}.version`]: version + 1
        });
        return { ok: true };
    });

    // --- Party Funds: Deposit ---
    registerGMQuery("depositToParty", async ({ partyActorId, amount }) => {
        const partyActor = game.actors.get(partyActorId);
        if (!partyActor) return { ok: false, reason: "no_party_actor" };

        await addGold(partyActor, amount);
        return { ok: true };
    });

    // --- Party Funds: Withdraw ---
    registerGMQuery("withdrawFromParty", async ({ partyActorId, amount }) => {
        const partyActor = game.actors.get(partyActorId);
        if (!partyActor) return { ok: false, reason: "no_party_actor" };

        // Re-read balance inside the handler — this is the atomic check
        if (getActorWealth(partyActor) < amount) return { ok: false, reason: "insufficient_funds" };

        await deductGold(partyActor, amount);
        return { ok: true };
    });

    // --- Party Inventory: Sell ---
    // Removes one unit of an item from the Party Actor and credits the sale price to the
    // party's own wealth (not the selling player's). Delegated to the GM
    // because players only hold Observer access on the Party Actor.
    registerGMQuery("sellFromParty", async ({ partyActorId, itemId, amount }) => {
        const partyActor = game.actors.get(partyActorId);
        if (!partyActor) return { ok: false, reason: "no_party_actor" };

        const item = partyActor.items.get(itemId);
        if (!item) return { ok: false, reason: "item_not_found" };

        await removeOneUnit(item);
        await addGold(partyActor, amount);
        return { ok: true };
    });

    // --- Negotiation: Start ---
    // Player initiates a price negotiation. Checks the global lock and writes
    // the initial negotiation state to the Party Actor flags.
    registerGMQuery("startNegotiation", async ({ playerId, playerName, itemUuid, itemId, itemName, basePrice, type, itemSource, playerOffer }) => {
        if (!game.settings.get(MODULE_ID, "negotiationsEnabled"))
            return { ok: false, reason: "disabled" };

        const partyActor = StockManager.getStoreActor();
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
        const partyActor = StockManager.getStoreActor();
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
        const partyActor = StockManager.getStoreActor();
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

/** Takes `amount` units of an item out of the store's stock. */
export const queryDecrementStock = (uuid, amount = 1) =>
    callGM("decrementStock", { uuid, amount });

/** Puts `amount` units of an item back into the store's stock. */
export const queryIncrementStock = (uuid, amount = 1) =>
    callGM("incrementStock", { uuid, amount });

/** Adds gold to the Party Actor. */
export const queryDepositToParty = (partyActorId, amount) =>
    callGM("depositToParty", { partyActorId, amount });

/** Takes gold from the Party Actor. The balance is checked on the GM's side. */
export const queryWithdrawFromParty = (partyActorId, amount) =>
    callGM("withdrawFromParty", { partyActorId, amount });

/** Removes one unit of an item from the Party Actor and credits the party with `amount`. */
export const querySellFromParty = (partyActorId, itemId, amount) =>
    callGM("sellFromParty", { partyActorId, itemId, amount });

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
