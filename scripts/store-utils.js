/*!
 * Daggerheart: Store
 * 2025 https://github.com/brunocalado
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License version 3.
 */

/**
 * Shared utility functions for the Daggerheart Store module.
 * Contains helpers used across multiple application classes
 * (store, config, randomizer, import/export).
 */

import { MODULE_ID, VALID_ITEM_TYPES, STORE_FLAGS } from "./store-constants.js";

const { DialogV2 } = foundry.applications.api;

/**
 * Reads a whole number typed by the user. Only an empty or invalid field takes the fallback: 0 is a
 * value like any other.
 */
export function parseWhole(value, fallback = 0) {
    const number = Number.parseInt(value);
    return Number.isNaN(number) ? fallback : number;
}

/**
 * The actor configured to hold the party's funds, the store's stock and the negotiation.
 * @returns {Actor|null}
 */
export function getPartyActor() {
    return game.actors.get(game.settings.get(MODULE_ID, "partyActorId")) ?? null;
}

// --- Item Helpers ---

/**
 * Returns the full list of valid item types, including any extra types from settings.
 * @returns {string[]}
 */
export function getValidItemTypes() {
    const extra = game.settings.get(MODULE_ID, "extraItemTypes") || "";
    if (!extra.trim()) return VALID_ITEM_TYPES;
    const extraTypes = extra.split(";").map(t => t.trim()).filter(t => t.length > 0);
    return [...VALID_ITEM_TYPES, ...extraTypes];
}

/**
 * Returns the store tier for an item, read from flags.
 * Falls back to system.tier if no flag is set. Defaults to 1.
 * @param {Object} item - The item document
 * @returns {number} Tier value (1-4), defaults to 1
 */
export function getItemTier(item) {
    const flagTier = item.getFlag?.(MODULE_ID, STORE_FLAGS.tier);
    const parsedFlagTier = parseInt(flagTier);
    if (parsedFlagTier >= 1 && parsedFlagTier <= 4) return parsedFlagTier;

    const sysTier = foundry.utils.getProperty(item, "system.tier");
    const parsedSysTier = parseInt(sysTier);
    if (parsedSysTier >= 1 && parsedSysTier <= 4) return parsedSysTier;

    return 1;
}

/**
 * Returns the store price for an item, read from flags.
 * Returns 0 if no price flag is set.
 * @param {Object} item - The item document
 * @returns {number} Price value or 0 if not found
 */
export function extractPriceFromDescription(item) {
    const flagPrice = item.getFlag?.(MODULE_ID, STORE_FLAGS.price);
    if (flagPrice !== undefined && flagPrice !== null) return parseInt(flagPrice, 10) || 0;
    return 0;
}

/**
 * Returns the original (pre-translation) name of a compendium document.
 * When Babele is active, translated documents store the English name in
 * flags.babele.originalName. Falls back to doc.name for untranslated items
 * or when Babele is not active.
 * @param {Object} doc - A Foundry Item document from a compendium
 * @returns {string}
 */
export function getOriginalName(doc) {
    return (game.modules.get("babele")?.active ? doc.flags?.babele?.originalName : null) ?? doc.name;
}

/**
 * Resolves the display data for an item, applying dh-unidentified masking when active.
 * When the dh-unidentified module is active and flags["dh-unidentified"].identified === false,
 * returns the masked name, image, and description instead of the real ones.
 * Falls back to the item's real values when the module is inactive, the flag is absent,
 * or identified is true.
 * @param {Object} doc - A Foundry Item document
 * @returns {{ isUnidentified: boolean, name: string, img: string, maskedDescription: string|null }}
 */
export function getUnidentifiedDisplayData(doc) {
    if (!game.modules.get("dh-unidentified")?.active) {
        return { isUnidentified: false, name: doc.name, img: doc.img, maskedDescription: null };
    }
    const flags = doc.flags?.["dh-unidentified"];
    if (!flags || flags.identified !== false) {
        return { isUnidentified: false, name: doc.name, img: doc.img, maskedDescription: null };
    }
    return {
        isUnidentified: true,
        name: flags.maskedName ?? doc.name,
        img: flags.maskedImg ?? doc.img,
        maskedDescription: flags.maskedDescription ?? ""
    };
}

/**
 * Removes one unit of an owned item. Daggerheart stacks identical loot and consumables on a
 * character, and every inventory type on a party, in `system.quantity`; deleting the document
 * would throw away the whole stack for the price of one.
 * @param {Item} [item]
 * @returns {Promise<boolean>} False when there was no unit to remove: no item, or an empty stack
 */
export async function removeOneUnit(item) {
    const quantity = item?.system.quantity ?? 1;
    if (!item || quantity < 1) return false;
    if (quantity > 1) await item.update({ "system.quantity": quantity - 1 });
    else await item.delete();
    return true;
}

// --- Currency Helpers ---

/**
 * Gets the currency name from the Daggerheart system settings.
 * @returns {string}
 */
export function getSystemCurrency() {
    try {
        const homebrewSettings = game.settings.get(CONFIG.DH.id, CONFIG.DH.SETTINGS.gameSettings.Homebrew);
        return homebrewSettings?.currency?.coins?.label || "Coins";
    } catch (e) {
        console.warn(`${MODULE_ID} | Could not fetch system currency name, falling back to 'Coins'.`, e);
        return "Coins";
    }
}

/**
 * Builds the display text for an amount of currency. Every price and balance the store shows
 * goes through here, so other modules can restyle money by listening to
 * `daggerheart-store.formatPrice` and replacing `data.text`.
 *
 * Design notes:
 * - A hook, not a `registerPriceFormatter(fn)` on `Store`: a registry would make the store own
 *   ordering and unregistering, which `Hooks.on`/`Hooks.off` already handle.
 * - `callAll`, not `call`: `call` stops at the first listener returning `false`, which means
 *   nothing for a "rewrite this text" event and would let one module silently disable another's.
 * - Only displayed text goes through here. Inputs (offers, transfer amounts, split payments) keep
 *   taking plain base-unit integers, so their labels name the base unit via `getSystemCurrency()`
 *   and nothing parses formatted text back into numbers.
 * - `text` is plain text. Templates escape it, but chat cards and dialogs are built as HTML
 *   strings and insert it as written.
 * @param {number} amount - Amount in the base unit (`system.gold.coins`)
 * @param {object} [options]
 * @param {boolean} [options.label=true] - Append the currency name. False where the UI already
 *   shows a coin icon and only the number is printed (item cards).
 * @returns {string} Plain text
 */
export function formatPrice(amount, { label = true } = {}) {
    const data = { amount, label, text: label ? `${amount} ${getSystemCurrency()}` : String(amount) };
    foundry.helpers.Hooks.callAll(`${MODULE_ID}.formatPrice`, data);
    return data.text;
}

/**
 * Calculates total wealth in coins across all denomination slots.
 * Used by the "smart" currency mode.
 * @param {Actor} actor - The actor to calculate wealth for
 * @returns {number} Total wealth in coins
 */
export function calculateTotalWealth(actor) {
    const gold = actor.system.gold || {};
    return (gold.chests || 0) * 1000 + (gold.bags || 0) * 100 + (gold.handfuls || 0) * 10 + (gold.coins || 0);
}

const DENOMINATIONS = { chests: 1000, bags: 100, handfuls: 10 };

/**
 * Splits a coin amount into the fewest denominations, largest first. Used by the "smart" currency
 * mode. A denomination the GM turned off in the system's Homebrew settings gets nothing: the
 * character sheet does not show it, so gold there would look lost. Coins take whatever is left.
 * @param {number} totalCoins
 * @returns {{chests: number, bags: number, handfuls: number, coins: number}}
 */
export function optimizeCurrency(totalCoins) {
    const { currency } = game.settings.get(CONFIG.DH.id, CONFIG.DH.SETTINGS.gameSettings.Homebrew);
    const gold = {};
    let coins = totalCoins;
    for (const [name, value] of Object.entries(DENOMINATIONS)) {
        gold[name] = currency[name].enabled ? Math.floor(coins / value) : 0;
        coins -= gold[name] * value;
    }
    return { ...gold, coins };
}

/**
 * Reads the actor's current wealth based on the active currency mode.
 * @param {Actor} actor - The actor
 * @returns {number} Total available wealth in coins
 */
export function getActorWealth(actor) {
    const currencyMode = game.settings.get(MODULE_ID, "currencyMode");
    if (currencyMode === "smart") return calculateTotalWealth(actor);
    return foundry.utils.getProperty(actor, "system.gold.coins") || 0;
}

/**
 * Deducts gold from an actor, respecting the active currency mode.
 * @param {Actor} actor - The actor to deduct from
 * @param {number} amount - Amount of coins to deduct
 */
export const deductGold = (actor, amount) => addGold(actor, -amount);

/**
 * Adds gold to an actor, respecting the active currency mode.
 * @param {Actor} actor - The actor to credit
 * @param {number} amount - Amount of coins to add
 */
export async function addGold(actor, amount) {
    const smart = game.settings.get(MODULE_ID, "currencyMode") === "smart";
    await actor.update({
        "system.gold": smart
            ? optimizeCurrency(calculateTotalWealth(actor) + amount)
            : { coins: getActorWealth(actor) + amount }
    });
}

// --- Chat Helpers ---

/**
 * Gets whisper recipients based on the privacy setting.
 * @param {string} [userId] - The player to include besides the GMs. Defaults to the current user.
 * @returns {string[]|null} Array of user IDs to whisper to, or null for public
 */
export function getChatWhisperRecipients(userId = game.user.id) {
    const privacy = game.settings.get(MODULE_ID, "chatPrivacy");
    if (privacy === "private") {
        const recipients = ChatMessage.getWhisperRecipients("GM").map(u => u.id);
        if (!recipients.includes(userId)) recipients.push(userId);
        return recipients;
    }
    return null;
}

/**
 * Builds a styled chat card HTML string used for all store transaction messages.
 * Centralizes the card template to avoid duplication across buy/sell/transfer actions.
 * @param {Object} options
 * @param {string} options.title - Header text (e.g. "Store Purchase", "Item Sold")
 * @param {string} options.borderColor - Border/header accent color
 * @param {string} options.body - Inner HTML content for the card body. It goes in as it is, so the
 *   caller escapes the names it puts there.
 * @returns {string} Complete chat card HTML
 */
export function buildChatCard({ title, borderColor, body }) {
    return `
    <div class="chat-card" style="border: 2px solid ${borderColor}; border-radius: 8px; overflow: hidden;">
        <header class="card-header flexrow" style="background: #191919 !important; padding: 8px; border-bottom: 2px solid ${borderColor};">
            <h3 class="noborder" style="margin: 0; font-weight: bold; color: ${borderColor} !important; font-family: 'Aleo', serif; text-align: center; text-transform: uppercase; letter-spacing: 1px; width: 100%;">
                ${title}
            </h3>
        </header>
        <div class="card-content" style="background: #2a2a2a; padding: 20px; display: flex; flex-direction: column; align-items: center; justify-content: center; text-align: center; color: #eee;">
            ${body}
        </div>
    </div>`;
}

// --- Epic Item Helpers ---

/**
 * Returns a text color suitable for contrast against the epic background tint.
 * @param {string} hex - Hex color string (e.g., "#9b59b6")
 * @returns {string} Text color hex
 */
export function getEpicTextColor(hex) {
    const darkBgColors = ["#9b59b6", "#e91e63", "#e74c3c", "#3498db"];
    return darkBgColors.includes(hex.toLowerCase()) ? "#e8e8e8" : "#000";
}

/**
 * Converts a hex color to a very subtle background tint (12% opacity over #e8e8e8 base).
 * @param {string} hex - Hex color string
 * @returns {string} Blended hex color for subtle background
 */
export function getEpicBgColor(hex) {
    const r = parseInt(hex.slice(1, 3), 16);
    const g = parseInt(hex.slice(3, 5), 16);
    const b = parseInt(hex.slice(5, 7), 16);
    const base = 0xe8;
    const mix = 0.12;
    const br = Math.round(base * (1 - mix) + r * mix);
    const bg = Math.round(base * (1 - mix) + g * mix);
    const bb = Math.round(base * (1 - mix) + b * mix);
    return `#${br.toString(16).padStart(2, "0")}${bg.toString(16).padStart(2, "0")}${bb.toString(16).padStart(2, "0")}`;
}

// --- Header Helper ---

/**
 * Returns the store header for an item, read from flags.
 * @param {Object} item - The item document
 * @returns {string|null} Header string or null if not set
 */
export function getItemHeader(item) {
    return item.getFlag?.(MODULE_ID, STORE_FLAGS.header) ?? null;
}

// --- Dialog Helper ---

/**
 * Asks for confirmation in the store's style, with a small form when `customContent` is given.
 * @param {Object} options - Dialog options
 * @param {string} options.title - Window title
 * @param {string} [options.icon] - Window icon class
 * @param {string} options.headerText - Header text displayed in the dialog
 * @param {string} [options.headerColor="#D4AF37"] - Color for the header
 * @param {string} options.message - Main message (supports HTML)
 * @param {string} [options.description] - Secondary description text
 * @param {string} [options.customContent] - Form fields, as HTML
 * @param {Object} [options.confirm] - Label and icon of the confirm button, with `customContent`
 * @returns {Promise<boolean|Object|null>} True, or the form's values with `customContent`. False or
 *   null when refused or closed.
 */
export async function showStoreDialog({
    title, icon = "fas fa-check", headerText, headerColor = "#D4AF37", message, description,
    customContent, confirm
}) {
    const content = `
        <div class="store-dialog-content">
            <h3 class="store-dialog-header" style="color: ${headerColor};">${headerText}</h3>
            <p class="store-dialog-message">${message}</p>
            ${description ? `<p class="store-dialog-description">${description}</p>` : ""}
        </div>
        ${customContent ?? ""}`;

    return DialogV2.confirm({
        window: { title, icon },
        content,
        classes: ["dhs-dialog"],
        modal: true,
        yes: customContent ? { ...confirm, callback: readDialogForm } : {},
        no: customContent ? { label: "Cancel", default: false } : {}
    });
}

/** Button callback for DialogV2: answers with the values of the dialog's form. */
export const readDialogForm = (event, button) =>
    new foundry.applications.ux.FormDataExtended(button.form).object;

/**
 * Cancel button for DialogV2.wait. It answers false because a callback that returns null or
 * undefined makes the dialog answer with the button's action, which reads as a yes.
 */
export const CANCEL_BUTTON = { action: "cancel", label: "Cancel", icon: "fas fa-times", type: "button", callback: () => false };
