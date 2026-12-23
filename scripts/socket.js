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
import { startNegotiation, actOnNegotiation } from "./negotiation.js";
import { MODULE_ID } from "./store-constants.js";

// A GM's client that is busy, drawing a large store for instance, answers late. Without a deadline it
// would still carry out a request whose sender had given up and refunded it, and gold would appear or
// vanish. So the GM refuses a request that arrives late, and the sender waits well past that point.
const START_WITHIN = 10000;
const ANSWER_WITHIN = 30000;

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
        const deadline = game.time.serverTime + START_WITHIN;
        return await gm.query(`${MODULE_ID}.${name}`, { ...data, deadline }, { timeout: ANSWER_WITHIN });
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
    CONFIG.queries[`${MODULE_ID}.${name}`] = (data, context) => {
        if (!game.user.isGM) return { ok: false, reason: "not_gm" };
        if (game.time.serverTime > data.deadline) return { ok: false, reason: "expired" };
        return handler(data, context);
    };
}

// One write at a time. Two requests that both read a number before either writes it would lose one
// of the two changes.
// A negotiation runs a sale, and a sale changes gold and stock, each step in its own queue:
// negotiation, then transaction, then funds or stock. A task that added to its own queue, or to an
// earlier one, would wait for itself forever.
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

    // --- Negotiation ---
    registerGMQuery("startNegotiation", (offer, { user }) => startNegotiation(offer, user));
    registerGMQuery("actOnNegotiation", (move, { user }) => actOnNegotiation(move, user));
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

/** Opens a price negotiation. See `startNegotiation` in negotiation.js for the offer. */
export const queryStartNegotiation = offer => callGM("startNegotiation", offer);

/** Makes a move in the negotiation in progress. See `actOnNegotiation` in negotiation.js. */
export const queryActOnNegotiation = move => callGM("actOnNegotiation", move);
