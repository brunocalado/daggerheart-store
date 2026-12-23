/*!
 * Daggerheart: Store
 * 2025 https://github.com/brunocalado
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License version 3.
 */

import { queryDecrementStock, queryIncrementStock } from "./socket.js";
import { getCategoryItems } from "./item-catalog.js";
import { MODULE_ID } from "./store-constants.js";
import { getPartyActor } from "./store-utils.js";

/**
 * StockManager - Manages the limited stock system.
 * Uses Actor Flags on the configured Party Actor to store stock data.
 * Stock writes are delegated to the GM via the query system (socket.js).
 * Players do NOT need Owner permission on the Party Actor.
 *
 * Data structure:
 * stock_<profile>: {
 *   items: {
 *     [sanitizedUuid]: { stockpile: { q: quantity, r: restockQuantity, u: unlimited } }
 *   },
 *   categoryDefaults: { [category]: { tier1, tier2, tier3, tier4 } }
 * }
 *
 * UUIDs are sanitized (dots replaced by pipes) because Foundry reads a dot in a key as a path.
 * E.g. "Compendium.daggerheart.weapons.Item.ABC123" -> "Compendium|daggerheart|weapons|Item|ABC123"
 */

export class StockManager {
    /**
     * Turns a UUID into an object key (dots replaced by pipes)
     * @param {string} uuid
     * @returns {string}
     */
    static sanitizeKey(uuid) {
        return uuid.replace(/\./g, "|");
    }

    /**
     * Returns the active stock namespace key for the current profile.
     * Namespaces stock data per-profile so multiple profiles on the same
     * Party Actor don't collide in a single flag bucket.
     * @returns {string} e.g. "stock_Default", "stock_Blacksmith"
     */
    static getStockKey() {
        const profile = game.settings.get(MODULE_ID, "currentProfile") || "Default";
        const safeProfile = profile.replace(/[^a-zA-Z0-9_-]/g, "_");
        return `stock_${safeProfile}`;
    }

    /**
     * Creates the active profile's stock on the Party Actor if it has none (GM only)
     * @returns {Promise<boolean>} Whether the stock is there
     */
    static async initializeStockData() {
        const actor = getPartyActor();
        if (!actor) return false;

        if (!game.user.isGM) return false;

        // Initialize stock bucket for the active profile if absent
        const stockKey = this.getStockKey();
        const existingStock = actor.getFlag(MODULE_ID, stockKey);
        if (!existingStock) {
            try {
                await actor.setFlag(MODULE_ID, stockKey, {
                    items: {},
                    categoryDefaults: this._getDefaultCategorySettings()
                });
                console.log(`${MODULE_ID} | Stock data initialized for profile "${stockKey}"`);
            } catch (err) {
                console.error(`${MODULE_ID} | Error initializing stock data:`, err);
                return false;
            }
        }

        return true;
    }

    /**
     * Whether the stock system is on
     * @returns {boolean}
     */
    static isStockEnabled() {
        return game.settings.get(MODULE_ID, "stockEnabled") ?? false;
    }

    /**
     * Gets the quantity of an item in stock
     * @param {string} itemUuid - E.g. "Compendium.daggerheart.weapons.Item.PC5EyEIq7NWBV0n5"
     * @returns {number|null} The quantity (null = unlimited)
     */
    static getStock(itemUuid) {
        if (!this.isStockEnabled()) return null;

        const actor = getPartyActor();
        if (!actor) return null;

        const stockData = actor.getFlag(MODULE_ID, `${this.getStockKey()}.items`) || {};
        const key = this.sanitizeKey(itemUuid);
        const itemStock = stockData[key];

        if (!itemStock?.stockpile || itemStock.stockpile.u) return null;
        return itemStock.stockpile.q ?? 0;
    }

    /**
     * Whether an item is explicitly marked as unlimited
     * @param {string} itemUuid
     * @returns {boolean}
     */
    static isUnlimited(itemUuid) {
        if (!this.isStockEnabled()) return false;

        const actor = getPartyActor();
        if (!actor) return false;

        const stockData = actor.getFlag(MODULE_ID, `${this.getStockKey()}.items`) || {};
        const key = this.sanitizeKey(itemUuid);
        const itemStock = stockData[key];

        return itemStock?.stockpile?.u === true;
    }

    /**
     * Sets the quantity of an item in stock (GM only)
     * @param {string} itemUuid
     * @param {number} quantity
     * @param {boolean} unlimited - If true, the quantity is ignored
     * @returns {Promise<boolean>} Whether it was set
     */
    static async setStock(itemUuid, quantity, unlimited = false) {
        if (!game.user.isGM) {
            console.warn(`${MODULE_ID} | Only GM can set stock`);
            return false;
        }

        const actor = getPartyActor();
        if (!actor) return false;

        try {
            const key = this.sanitizeKey(itemUuid);
            const stockKey = this.getStockKey();
            const stockItems = actor.getFlag(MODULE_ID, `${stockKey}.items`) || {};
            const existingRestock = stockItems[key]?.stockpile?.r;

            stockItems[key] = {
                stockpile: {
                    q: unlimited ? null : Math.max(0, quantity),
                    r: existingRestock ?? (unlimited ? 0 : Math.max(0, quantity)),
                    u: unlimited
                }
            };

            await actor.setFlag(MODULE_ID, `${stockKey}.items`, stockItems);
            return true;
        } catch (err) {
            console.error(`${MODULE_ID} | Error setting stock for "${itemUuid}":`, err);
            return false;
        }
    }

    /**
     * Takes one unit of an item out of the stock, on the GM's side. Asks nothing of the GM when the
     * item has no limit.
     * @param {string} itemUuid - Item UUID
     * @returns {Promise<{ok: boolean, tracked?: boolean, reason?: string}>}
     */
    static async decrementStock(itemUuid) {
        if (this.getStock(itemUuid) === null) return { ok: true, tracked: false };
        return queryDecrementStock(itemUuid);
    }

    /**
     * Puts one unit of an item back into the stock, on the GM's side.
     * @param {string} itemUuid - Item UUID
     * @returns {Promise<{ok: boolean, tracked?: boolean, reason?: string}>}
     */
    static async incrementStock(itemUuid) {
        if (!this.isStockEnabled() || !getPartyActor()) return { ok: true, tracked: false };
        return queryIncrementStock(itemUuid);
    }

    /**
     * Sets the stock of every item of the standard categories to its category and tier's default.
     * @param {Object} categoryDefaults - Default quantities by category and tier
     * @returns {Promise<number>} Number of items updated
     */
    static async batchApplyDefaults(categoryDefaults) {
        const actor = getPartyActor();
        const items = {};
        for (const [category, defaults] of Object.entries(categoryDefaults)) {
            for (const { doc, tier } of await getCategoryItems(category)) {
                const quantity = defaults[`tier${tier}`] || 0;
                items[this.sanitizeKey(doc.uuid)] = { stockpile: { q: quantity, r: quantity, u: false } };
            }
        }

        await actor.setFlag(MODULE_ID, `${this.getStockKey()}.items`, items);
        return Object.keys(items).length;
    }

    /**
     * Puts every limited item back to its restock quantity (GM only)
     */
    static async resetAllStock() {
        if (!game.user.isGM) return;

        const actor = getPartyActor();
        if (!actor) return;

        try {
            const stockKey = this.getStockKey();
            const stockData = actor.getFlag(MODULE_ID, `${stockKey}.items`) || {};
            let hasChanges = false;

            for (const [key, itemStock] of Object.entries(stockData)) {
                if (!itemStock.stockpile?.u) {
                    stockData[key].stockpile.q = itemStock.stockpile?.r || 0;
                    hasChanges = true;
                }
            }

            if (hasChanges) await actor.setFlag(MODULE_ID, `${stockKey}.items`, stockData);
        } catch (err) {
            console.error(`${MODULE_ID} | Error during full restock:`, err);
        }
    }

    /**
     * The default stock quantities by category and tier
     */
    static _getDefaultCategorySettings() {
        return {
            "Primary Weapons": { tier1: 10, tier2: 5, tier3: 3, tier4: 1 },
            "Secondary Weapons": { tier1: 10, tier2: 5, tier3: 3, tier4: 1 },
            "Armors": { tier1: 8, tier2: 4, tier3: 2, tier4: 1 },
            "Wheelchairs": { tier1: 5, tier2: 3, tier3: 2, tier4: 1 },
            "Potions": { tier1: 20, tier2: 15, tier3: 10, tier4: 5 },
            "Consumables": { tier1: 15, tier2: 10, tier3: 5, tier4: 3 },
            "Loot": { tier1: 10, tier2: 7, tier3: 4, tier4: 2 }
        };
    }
}
