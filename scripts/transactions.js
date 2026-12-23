/*!
 * Daggerheart: Store
 * 2025 https://github.com/brunocalado
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License version 3.
 */

/**
 * Buying and selling, without windows, chat or sound: whoever calls these shows the outcome.
 *
 * They run on the client that owns the character. Moving them to the GM's client would protect
 * nothing, since a player can already edit their own character's gold and items. Only what the
 * players share, the party's gold and the stock, goes through the GM.
 */

import { MODULE_ID } from "./store-constants.js";
import { StockManager } from "./stock-manager.js";
import { queryDepositToParty, queryWithdrawFromParty, querySellFromParty } from "./socket.js";
import { getPartyActor, getActorWealth, deductGold, addGold, removeOneUnit } from "./store-utils.js";

// Two quick clicks would otherwise both read the same balance, and one charge would be lost.
const transactionQueue = new foundry.utils.Semaphore(1);

const FAILURES = {
    no_gm: "A GM must be connected for this.",
    out_of_stock: "This item is out of stock.",
    insufficient_funds: "There is not enough gold to pay for this.",
    item_not_found: "The item is no longer there.",
    expired: "The GM's client took too long to answer, so nothing was done. Try again.",
    query_failed: "The GM's client did not answer. Check with the GM before trying again.",
    undo_failed: "The purchase failed and could not be fully undone. Check the gold and the stock with the GM.",
    disabled: "Negotiations are disabled by the GM.",
    negotiation_locked: "Another negotiation is already in progress.",
    no_negotiation: "This negotiation is already over.",
    not_your_turn: "It is the other side's turn to answer.",
    no_character: "The player has no assigned character."
};

/**
 * @param {string} reason - The `reason` of a failed transaction or query
 * @returns {string} What to tell the user about it
 */
export const describeFailure = reason =>
    FAILURES[reason] ?? "The store could not complete this. Nothing was charged.";

/**
 * Buys one unit of an item. Either everything happens or everything done so far is undone.
 * @param {object} purchase
 * @param {string} purchase.itemUuid
 * @param {Actor} purchase.recipient
 * @param {{actor: Actor, amount: number}[]} purchase.payers
 * @returns {Promise<{ok: true, source: Item} | {ok: false, reason: string}>}
 */
export const buyItem = purchase => transactionQueue.add(runPurchase, purchase);

async function runPurchase({ itemUuid, recipient, payers }) {
    // By design the store sells only while a GM is connected, whatever the item.
    if (!game.users.activeGM) return { ok: false, reason: "no_gm" };

    const source = await fromUuid(itemUuid);
    if (!source) return { ok: false, reason: "item_not_found" };

    const undo = [];
    const cancel = async reason => {
        let undone = true;
        for (const step of undo.reverse()) undone = (await step()).ok && undone;
        return { ok: false, reason: undone ? reason : "undo_failed" };
    };

    try {
        // Stock goes first: it is the only step another player can win.
        const stock = await StockManager.decrementStock(itemUuid);
        if (!stock.ok) return cancel(stock.reason);
        if (stock.tracked) undo.push(() => StockManager.incrementStock(itemUuid));

        for (const { actor, amount } of payers) {
            if (amount === 0) continue;
            const paid = await charge(actor, amount);
            if (!paid.ok) return cancel(paid.reason);
            undo.push(() => refund(actor, amount));
        }

        // Always a new document, even when the recipient already holds an identical stack:
        // merging into it would mean copying the system's own item-identity rules.
        const [item] = await recipient.createEmbeddedDocuments("Item", [source.toObject()]);
        return item ? { ok: true, source } : cancel("item_refused");
    } catch (err) {
        console.error(`${MODULE_ID} | Purchase of ${itemUuid} failed:`, err);
        return cancel("failed");
    }
}

/** Takes gold from an actor. The Party Actor is charged by the GM, who checks the balance there. */
async function charge(actor, amount) {
    if (actor === getPartyActor()) return queryWithdrawFromParty(amount);
    if (getActorWealth(actor) < amount) return { ok: false, reason: "insufficient_funds" };
    await deductGold(actor, amount);
    return { ok: true };
}

/** Gives back what `charge` took. */
async function refund(actor, amount) {
    if (actor === getPartyActor()) return queryDepositToParty(amount);
    await addGold(actor, amount);
    return { ok: true };
}

/**
 * Sells one unit of an item. The proceeds go to the actor that owned it.
 * @param {object} sale
 * @param {Actor} sale.seller
 * @param {string} sale.itemId - Id of the item on the seller
 * @param {string} [sale.itemUuid] - UUID of the store's own copy, whose stock goes up
 * @param {number} sale.price
 * @returns {Promise<{ok: true, stockUpdated: boolean} | {ok: false, reason: string}>}
 */
export const sellItem = sale => transactionQueue.add(runSale, sale);

async function runSale({ seller, itemId, itemUuid, price }) {
    if (seller === getPartyActor()) {
        const sold = await querySellFromParty(itemId, price);
        if (!sold.ok) return sold;
    } else {
        if (!await removeOneUnit(seller.items.get(itemId))) return { ok: false, reason: "item_not_found" };
        await addGold(seller, price);
    }
    // The sale stands even if the stock could not be raised: the player did their part.
    const stock = itemUuid ? await StockManager.incrementStock(itemUuid) : { ok: true };
    return { ok: true, stockUpdated: stock.ok };
}
