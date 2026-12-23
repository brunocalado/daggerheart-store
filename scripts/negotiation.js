/*!
 * Daggerheart: Store
 * 2025 https://github.com/brunocalado
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License version 3.
 */

/**
 * The rules of a price negotiation. Everything here runs on the active GM's client, called by the
 * queries in socket.js, and the deal is settled here too: the player may have reloaded or left by
 * the time it is accepted.
 *
 * The negotiation lives in a flag on the Party Actor, so every client can show it. A flag that
 * exists is a negotiation in progress; ending one removes it.
 */

import { MODULE_ID, NEGOTIATION_FLAG_KEY, NEGOTIATION_STAGES } from "./store-constants.js";
import { buyItem, sellItem } from "./transactions.js";
import { buildStoreCatalogIndex, getCategoryItems } from "./item-catalog.js";
import { getBuyPrice, getSellPrice } from "./vendor-pricing.js";
import {
    getPartyActor, getUnidentifiedDisplayData, getChatWhisperRecipients, buildChatCard, formatPrice
} from "./store-utils.js";

const { escapeHTML } = foundry.utils;

/**
 * Whose turn it is at each stage, and what they may do then. "cancel" is not listed: both sides
 * can do it at any stage.
 */
const MOVES = {
    [NEGOTIATION_STAGES.PENDING_GM]:       { accept: "gm", counter: "gm" },
    [NEGOTIATION_STAGES.PENDING_PLAYER]:   { accept: "player", final: "player" },
    [NEGOTIATION_STAGES.PENDING_GM_FINAL]: { accept: "gm" }
};

// One move at a time: two clicks on Accept must not settle the same deal twice.
const negotiationQueue = new foundry.utils.Semaphore(1);

const isOffer = value => Number.isInteger(value) && value > 0;

/**
 * Opens a negotiation with a player's first offer.
 * @param {object} offer
 * @param {"buy"|"sell"} offer.type
 * @param {string} [offer.itemUuid] - For a purchase, the store's copy of the item
 * @param {string} [offer.category] - For a purchase, the category it was found in
 * @param {string} [offer.itemId] - For a sale, the id of the item on its owner
 * @param {"personal"|"party"} [offer.itemSource] - For a sale, whose item it is
 * @param {number} offer.playerOffer
 * @param {User} user - Who sent the offer
 * @returns {Promise<{ok: boolean, reason?: string}>}
 */
export const startNegotiation = (offer, user) => negotiationQueue.add(async () => {
    const { type, itemUuid, category, itemId, itemSource, playerOffer } = offer;
    if (!game.settings.get(MODULE_ID, "negotiationsEnabled")) return { ok: false, reason: "disabled" };

    const party = getPartyActor();
    if (!party) return { ok: false, reason: "no_party_actor" };

    const existing = party.getFlag(MODULE_ID, NEGOTIATION_FLAG_KEY);
    if (existing && existing.playerId !== user.id) return { ok: false, reason: "negotiation_locked" };

    if (!user.character) return { ok: false, reason: "no_character" };
    if (!isOffer(playerOffer)) return { ok: false, reason: "invalid_amount" };

    const fromParty = type === "sell" && itemSource === "party";
    if (fromParty && !party.testUserPermission(user, "OWNER")) return { ok: false, reason: "not_owner" };
    const listing = type === "buy"
        ? await findPurchase(itemUuid, category, user.character)
        : await findSale((fromParty ? party : user.character).items.get(itemId));
    if (!listing) return { ok: false, reason: "item_not_found" };

    await party.setFlag(MODULE_ID, NEGOTIATION_FLAG_KEY, {
        playerId:   user.id,
        playerName: user.name,
        itemUuid:   listing.storeUuid,
        itemId:     itemId ?? null,
        // The player reads this name: an unidentified item must keep its masked one.
        itemName:   getUnidentifiedDisplayData(listing.item).name,
        basePrice:  listing.price,
        type,
        itemSource: fromParty ? "party" : "personal",
        playerOffer,
        gmCounter:  null,
        stage:      NEGOTIATION_STAGES.PENDING_GM
    });
    return { ok: true };
});

/** The item a character wants to buy, at the price their own store window shows. */
async function findPurchase(itemUuid, category, character) {
    const entry = (await getCategoryItems(category)).find(({ doc }) => doc.uuid === itemUuid);
    if (!entry) return null;
    return { item: entry.doc, storeUuid: itemUuid, price: getBuyPrice(entry.doc.name, entry.price, character) };
}

/** The item someone wants to sell, at the store's price for it, 0 when it has none. */
async function findSale(item) {
    if (!item) return null;
    const catalog = await buildStoreCatalogIndex();
    return { item, storeUuid: catalog.get(item.name)?.doc.uuid ?? null, price: getSellPrice(item, catalog) ?? 0 };
}

/**
 * Applies one side's move to the negotiation in progress.
 * @param {object} move
 * @param {"accept"|"counter"|"final"|"cancel"} move.action
 * @param {number} [move.amount] - For "counter" and "final"
 * @param {User} user - Who sent the move
 * @returns {Promise<{ok: boolean, reason?: string}>}
 */
export const actOnNegotiation = ({ action, amount }, user) => negotiationQueue.add(async () => {
    const party = getPartyActor();
    const flag = party?.getFlag(MODULE_ID, NEGOTIATION_FLAG_KEY);
    if (!flag) return { ok: false, reason: "no_negotiation" };

    const side = user.isGM ? "gm" : user.id === flag.playerId ? "player" : null;
    if (!side) return { ok: false, reason: "not_yours" };
    if (action === "cancel") return finish(party, flag);
    if (MOVES[flag.stage]?.[action] !== side) return { ok: false, reason: "not_your_turn" };
    if (action === "accept") return settle(party, flag, side === "player" ? flag.gmCounter : flag.playerOffer);

    if (!isOffer(amount)) return { ok: false, reason: "invalid_amount" };
    await party.setFlag(MODULE_ID, NEGOTIATION_FLAG_KEY, action === "counter"
        ? { gmCounter: amount, stage: NEGOTIATION_STAGES.PENDING_PLAYER }
        : { playerOffer: amount, stage: NEGOTIATION_STAGES.PENDING_GM_FINAL });
    return { ok: true };
});

/** Carries out the deal at the agreed price. */
async function settle(party, flag, price) {
    const character = game.users.get(flag.playerId)?.character;
    if (!character) return { ok: false, reason: "no_character" };

    const { itemUuid, itemId } = flag;
    const result = flag.type === "buy"
        ? await buyItem({ itemUuid, recipient: character, payers: [{ actor: character, amount: price }] })
        : await sellItem({ seller: flag.itemSource === "party" ? party : character, itemId, itemUuid, price });

    // On failure the negotiation stays open: whoever accepted sees why, and both can still act.
    return result.ok ? finish(party, flag, price) : result;
}

/**
 * Ends the negotiation and says how in chat.
 * @param {Actor} party
 * @param {object} flag - The negotiation that ends
 * @param {number} [agreedPrice] - Absent when it was cancelled
 */
async function finish(party, flag, agreedPrice) {
    await party.unsetFlag(MODULE_ID, NEGOTIATION_FLAG_KEY);

    const card = agreedPrice === undefined ? {
        title: "Negotiation Cancelled",
        borderColor: "#C9A060",
        body: `The negotiation for <strong>${escapeHTML(flag.itemName)}</strong> was cancelled.`
    } : {
        title: "Negotiation Accepted",
        borderColor: "#27ae60",
        body: `
            <strong>${escapeHTML(flag.playerName)}</strong> ${flag.type === "buy" ? "bought" : "sold"}
            <strong>${escapeHTML(flag.itemName)}</strong> for
            <strong>${formatPrice(agreedPrice)}</strong>
            <span style="color:var(--color-text-secondary)"> (listed: ${formatPrice(flag.basePrice)})</span>`
    };
    const chatData = {
        content: buildChatCard(card),
        speaker: foundry.documents.ChatMessage.implementation.getSpeaker({ actor: game.users.get(flag.playerId)?.character })
    };
    const whisperTo = getChatWhisperRecipients(flag.playerId);
    if (whisperTo) chatData.whisper = whisperTo;
    if (agreedPrice !== undefined) chatData.sound = `modules/${MODULE_ID}/assets/audio/coins.mp3`;
    await foundry.documents.ChatMessage.implementation.create(chatData);
    return { ok: true };
}

/**
 * Removes a negotiation that is over but was left on the Party Actor. Up to 0.8.0 the flag was
 * marked as cancelled or accepted before being removed, and a reload in between left it there,
 * where it would now read as open.
 */
export async function clearFinishedNegotiation() {
    const party = getPartyActor();
    const flag = party?.getFlag(MODULE_ID, NEGOTIATION_FLAG_KEY);
    if (flag && (flag.active === false || !(flag.stage in MOVES))) {
        await party.unsetFlag(MODULE_ID, NEGOTIATION_FLAG_KEY);
    }
}
