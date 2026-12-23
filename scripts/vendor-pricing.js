/*!
 * Daggerheart: Store
 * 2025 https://github.com/brunocalado
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License version 3.
 */

/**
 * What a character pays and is paid: the sale, vendor relationship and Presence math, and the
 * badges that show it in the config window.
 *
 * Sign conventions:
 *  - Positive relation level → buyer gets a discount → multiplier < 1.
 *  - Negative relation level → buyer pays more → multiplier > 1.
 *  - Positive presence value → discount → presenceMultiplier < 1.
 *  - Negative presence value → markup → presenceMultiplier > 1.
 */

import { MODULE_ID } from "./store-constants.js";
import { extractPriceFromDescription } from "./store-utils.js";

const NEUTRAL_BADGE = { text: "—", className: "effect-neutral" };

/**
 * Multiplier applied to a base price by the relation level.
 * @param {number} level - Relation level (negative, zero, or positive)
 * @param {number} pct - Configured percentage for that level (e.g. 25 for 25%)
 * @returns {number}
 */
export function getRelationMultiplier(level, pct) {
    if (level < 0) return 1 + pct / 100;
    if (level > 0) return 1 - pct / 100;
    return 1;
}

/**
 * Multiplier applied to a base price by an actor's presence trait.
 * @param {number} presenceValue - The actor's presence trait value
 * @param {number} modifierPct - The configured "% per presence point" modifier
 * @returns {number}
 */
export function getPresenceMultiplier(presenceValue, modifierPct) {
    const presencePctRaw = presenceValue * modifierPct;
    return 1 - presencePctRaw / 100;
}

/**
 * What a character pays for an item: the sale, then the vendor relationship, then Presence, each
 * rounded up.
 * @param {string} name - Item name, which is what a sale is stored under
 * @param {number} price - Price from the item catalog
 * @param {Actor|null} character - Null for the GM's view, where only the sale counts
 * @returns {number}
 */
export function getBuyPrice(name, price, character) {
    const setting = key => game.settings.get(MODULE_ID, key);
    if (setting("saleItems")[name]) price = Math.ceil(price * (1 - setting("saleDiscount") / 100));
    if (!character) return price;

    const level = setting("vendorRelationships")[character.id] ?? 0;
    price = Math.ceil(price * getRelationMultiplier(level, setting("vendorRelationLevels")[level] ?? 0));

    const presence = foundry.utils.getProperty(character, "system.traits.presence.value");
    const modifier = setting("vendorPresenceModifier");
    if (!setting("vendorPresenceEnabled") || !presence || modifier <= 0) return price;
    return Math.max(1, Math.ceil(price * getPresenceMultiplier(presence, modifier)));
}

/**
 * What the store pays for an item an actor owns: a share of its price in the store or, when the
 * store does not have it, of the price the Item Tagger gave it.
 * @param {Item} item
 * @param {Map<string, {price: number}>} catalog - From `buildStoreCatalogIndex`
 * @returns {number|null} Null when nothing gives the item a price
 */
export function getSellPrice(item, catalog) {
    let price = catalog.get(item.name)?.price;
    if (price === undefined) {
        const taggedPrice = extractPriceFromDescription(item);
        if (!taggedPrice) return null;
        price = Math.ceil(taggedPrice * game.settings.get(MODULE_ID, "priceModifier") / 100);
    }
    return Math.floor(price * game.settings.get(MODULE_ID, "sellRatio"));
}

/**
 * Renders the relation-effect badge for the vendor relationships table.
 * @param {number} level - Relation level
 * @param {number} pct - Configured percentage for that level
 * @returns {{text: string, className: string}}
 */
export function formatRelationBadge(level, pct) {
    if (level < 0) return { text: `+${pct}%`, className: "effect-up" };
    if (level > 0) return { text: `-${pct}%`, className: "effect-down" };
    return { ...NEUTRAL_BADGE };
}

/**
 * Renders the presence-effect badge. The raw presence percentage (used both
 * for display and for the total calculation) is passed in by the caller so
 * it stays the single source of truth at the call site.
 *
 * @param {number} presenceValue - The actor's presence trait value
 * @param {number} presencePctRaw - presenceValue * modifierPct
 * @returns {{text: string, className: string}}
 */
export function formatPresenceBadge(presenceValue, presencePctRaw) {
    if (presenceValue > 0) {
        return { text: `-${Math.abs(presencePctRaw).toFixed(1)}%`, className: "effect-down" };
    }
    if (presenceValue < 0) {
        return { text: `+${Math.abs(presencePctRaw).toFixed(1)}%`, className: "effect-up" };
    }
    return { ...NEUTRAL_BADGE };
}

/**
 * Renders the combined "total" badge (relation × presence) shown when the
 * presence modifier is enabled. Returns the neutral badge when the combined
 * effect is below the 0.05% display threshold.
 *
 * @param {number} totalPct - (combinedMultiplier - 1) * 100
 * @returns {{text: string, className: string}}
 */
export function formatTotalBadge(totalPct) {
    if (Math.abs(totalPct) < 0.05) return { ...NEUTRAL_BADGE };
    if (totalPct < 0) {
        return { text: `${totalPct.toFixed(1)}%`, className: "effect-down" };
    }
    return { text: `+${totalPct.toFixed(1)}%`, className: "effect-up" };
}
