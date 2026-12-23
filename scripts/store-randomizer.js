/*!
 * Daggerheart: Store
 * 2025 https://github.com/brunocalado
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License version 3.
 */

import { StockManager } from "./stock-manager.js";
import { getCategoryItems } from "./item-catalog.js";
import { MODULE_ID, STANDARD_CATEGORIES, CUSTOM_TAB } from "./store-constants.js";
import { getPartyActor, parseWhole, showStoreDialog } from "./store-utils.js";

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;

/** The numbers of a category's row, as they are saved, and the input that holds each one. */
const ROW_FIELDS = {
    minItems: "rand-min-items",
    maxItems: "rand-max-items",
    qtyMin: "rand-qty-min",
    qtyMax: "rand-qty-max",
    salesMin: "rand-sales-min",
    salesMax: "rand-sales-max",
    varMin: "rand-var-min",
    varMax: "rand-var-max"
};

/**
 * Store Randomizer Application (Application V2)
 * Allows GM to randomize which items are visible in each category
 */
export class StoreRandomizer extends HandlebarsApplicationMixin(ApplicationV2) {
    constructor(options) {
        super(options);
    }

    static DEFAULT_OPTIONS = {
        id: "daggerheart-store-randomizer",
        tag: "div",
        window: {
            title: "Store Randomizer",
            icon: "fas fa-dice",
            resizable: true
        },
        position: { width: 750, height: 700 },
        actions: {
            randomizeCategory: StoreRandomizer.prototype._onRandomizeCategory,
            randomizeAll: StoreRandomizer.prototype._onRandomizeAll,
            resetAll: StoreRandomizer.prototype._onResetAll,
            resetCategoryDefaults: StoreRandomizer.prototype._onResetCategoryDefaults,
            openInstructions: StoreRandomizer.prototype._onOpenInstructions,
            setMaxToTotal: StoreRandomizer.prototype._onSetMaxToTotal
        }
    };

    static PARTS = {
        main: {
            template: "modules/daggerheart-store/templates/store-randomizer.hbs"
        }
    };

    _onRender(context, options) {
        super._onRender(context, options);
        const inputs = this.element.querySelectorAll('.randomizer-inputs-row input[type="number"]');
        for (const input of inputs) {
            input.addEventListener("change", () => this._saveRandomizerSettings());
        }
    }

    /**
     * @param {string} categoryKey
     * @returns {HTMLElement}
     */
    _getRow(categoryKey) {
        return this.element.querySelector(`.category-randomizer-row[data-category="${categoryKey}"]`);
    }

    /**
     * @param {HTMLElement} row
     * @returns {Object<string, number>} The row's numbers, by the names in ROW_FIELDS
     */
    _readRow(row) {
        return Object.fromEntries(Object.entries(ROW_FIELDS)
            .map(([field, input]) => [field, parseWhole(row.querySelector(`.${input}`).value)]));
    }

    /**
     * Gathers all randomizer input values and persists them to the setting
     */
    _saveRandomizerSettings() {
        const rows = [...this.element.querySelectorAll(".category-randomizer-row")];
        const settings = Object.fromEntries(rows.map(row => [row.dataset.category, this._readRow(row)]));
        game.settings.set(MODULE_ID, "randomizerSettings", settings);
    }

    async _prepareContext(options) {
        const hiddenCategories = game.settings.get(MODULE_ID, "hiddenCategories");
        const customTabCompendiums = game.settings.get(MODULE_ID, "customTabCompendiums") || [];
        const customTabName = game.settings.get(MODULE_ID, "customTabName");

        let categories = foundry.utils.deepClone(STANDARD_CATEGORIES);

        const hasCustomTab = customTabCompendiums.some(p => p && p.trim() !== "");
        if (hasCustomTab) {
            categories.push({
                id: "custom-tab",
                label: customTabName || "General",
                key: CUSTOM_TAB
            });
        }

        categories = categories.filter(c => !hiddenCategories[c.key]);

        // Hoist store actor lookups outside the loop — they are the same for every category
        const storeActor = getPartyActor();
        const stockKey = StockManager.getStockKey();
        const categoryDefaults = storeActor?.getFlag(MODULE_ID, `${stockKey}.categoryDefaults`) || StockManager._getDefaultCategorySettings();

        await Promise.all(categories.map(async (cat) => {
            cat.itemCount = (await this._getCategoryItems(cat.key)).length;

            const catDefaults = categoryDefaults[cat.key];
            if (catDefaults) {
                cat.defaultQty = Math.max(catDefaults.tier1 || 0, catDefaults.tier2 || 0, catDefaults.tier3 || 0, catDefaults.tier4 || 0);
            } else {
                cat.defaultQty = 10;
            }
        }));

        // Attach saved randomizer values to each category
        const savedRandomizer = game.settings.get(MODULE_ID, "randomizerSettings") || {};
        for (const cat of categories) {
            const saved = savedRandomizer[cat.key] || {};
            cat.savedMinItems = saved.minItems ?? 0;
            cat.savedMaxItems = saved.maxItems ?? cat.itemCount;
            cat.savedQtyMin = saved.qtyMin ?? 1;
            cat.savedQtyMax = saved.qtyMax ?? cat.defaultQty;
            cat.savedSalesMin = saved.salesMin ?? 0;
            cat.savedSalesMax = saved.salesMax ?? 0;
            cat.savedVarMin = saved.varMin ?? 0;
            cat.savedVarMax = saved.varMax ?? 0;
        }

        return {
            categories: categories
        };
    }

    /**
     * The items of a category that the GM sees in the store: hidden ones included, tiers turned off
     * left out.
     * @param {string} categoryKey
     * @returns {Promise<{name: string, uuid: string, basePrice: number}[]>}
     */
    async _getCategoryItems(categoryKey) {
        const visibleTiers = game.settings.get(MODULE_ID, "allowedTiers")[categoryKey] || { 1: true, 2: true, 3: true, 4: true };
        const items = await getCategoryItems(categoryKey);
        return items
            .filter(({ tier }) => categoryKey === CUSTOM_TAB || visibleTiers[tier])
            .map(({ doc, listPrice }) => ({ name: doc.name, uuid: doc.uuid, basePrice: listPrice }));
    }

    /**
     * Resets input fields for a specific category to default values.
     */
    _onResetCategoryDefaults(event, target) {
        const categoryKey = target.dataset.category;
        const itemCount = parseWhole(target.dataset.itemCount);
        const defaultQty = parseWhole(target.dataset.defaultQty);

        let defaults = { minItems: 0, maxItems: itemCount, qtyMin: 1, qtyMax: defaultQty, salesMin: 0, salesMax: 0, varMin: 0, varMax: 0 };

        const currentProfile = game.settings.get(MODULE_ID, "currentProfile");
        if (currentProfile !== "Default") {
            const profiles = game.settings.get(MODULE_ID, "storeProfiles");
            const profileData = profiles[currentProfile];
            if (profileData?.randomizerSettings?.[categoryKey]) {
                defaults = profileData.randomizerSettings[categoryKey];
            }
        }

        const row = this._getRow(categoryKey);
        for (const [field, input] of Object.entries(ROW_FIELDS)) {
            row.querySelector(`.${input}`).value = defaults[field];
        }

        this._saveRandomizerSettings();
    }

    /**
     * Sets Items Max to the total number of available items in the category
     */
    _onSetMaxToTotal(_event, target) {
        this._getRow(target.dataset.category).querySelector(`.${ROW_FIELDS.maxItems}`).value = target.dataset.itemCount;
        this._saveRandomizerSettings();
    }

    /**
     * Handles opening the instructions journal
     */
    async _onOpenInstructions(event, target) {
        const uuid = "Compendium.daggerheart-store.journals.JournalEntry.fIXCeXWeDbAu3uFg.JournalEntryPage.SqoXdZ1yaCPsXA9v";
        const page = await fromUuid(uuid);
        if (page) {
            const journal = page.parent;
            if (journal) {
                journal.sheet.render(true, { pageId: page.id });
            }
        } else {
            ui.notifications.warn("Instructions journal not found in the compendium.");
        }
    }

    /**
     * Fisher-Yates shuffle algorithm
     * Provides uniform distribution and O(n) performance
     * @param {Array} array - Array to shuffle (modified in-place)
     * @returns {Array} - The shuffled array
     */
    _fisherYatesShuffle(array) {
        for (let i = array.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            [array[i], array[j]] = [array[j], array[i]];
        }
        return array;
    }

    /**
     * Randomize a single category
     */
    async _onRandomizeCategory(event, target) {
        const categoryKey = target.dataset.category;
        await this._randomizeCategory(categoryKey, this._readRow(this._getRow(categoryKey)));
    }

    /**
     * Core randomization logic for a category
     */
    async _randomizeCategory(categoryKey, { minItems, maxItems, qtyMin, qtyMax, salesMin, salesMax, varMin, varMax }) {
        const allItems = await this._getCategoryItems(categoryKey);

        if (allItems.length === 0) return;

        const lockedItems = game.settings.get(MODULE_ID, "lockedItems") || {};
        const items = allItems.filter(i => !lockedItems[i.name]);

        if (items.length === 0) return;

        const effectiveMax = Math.min(maxItems, items.length);
        const effectiveMin = Math.min(minItems, effectiveMax);

        const numVisible = Math.floor(Math.random() * (effectiveMax - effectiveMin + 1)) + effectiveMin;

        const shuffled = this._fisherYatesShuffle([...items]);
        const visibleItems = shuffled.slice(0, numVisible);
        const hiddenItemNames = shuffled.slice(numVisible).map(i => i.name);

        const hiddenItems = foundry.utils.deepClone(game.settings.get(MODULE_ID, "hiddenItems")) || {};
        const saleItems = foundry.utils.deepClone(game.settings.get(MODULE_ID, "saleItems")) || {};
        const priceOverrides = foundry.utils.deepClone(game.settings.get(MODULE_ID, "priceOverrides")) || {};

        // Clear only unlocked items in this category
        for (const item of items) {
            delete hiddenItems[item.name];
            delete saleItems[item.name];
            delete priceOverrides[item.name];
        }

        for (const name of hiddenItemNames) {
            hiddenItems[name] = true;
        }

        // Determine sale items from visible ones
        const effectiveSalesMax = Math.min(salesMax, visibleItems.length);
        const effectiveSalesMin = Math.min(salesMin, effectiveSalesMax);
        const numSales = Math.floor(Math.random() * (effectiveSalesMax - effectiveSalesMin + 1)) + effectiveSalesMin;

        const saleShuffled = this._fisherYatesShuffle([...visibleItems]);
        const itemsOnSale = saleShuffled.slice(0, numSales);

        for (const item of itemsOnSale) {
            saleItems[item.name] = true;
        }

        // Apply price variation to visible items
        for (const item of visibleItems) {
            if (varMin > 0 || varMax > 0) {
                const variationPercent = (Math.random() * (varMin + varMax)) - varMin;
                const multiplier = 1 + (variationPercent / 100);
                const newPrice = Math.max(1, Math.round(item.basePrice * multiplier));

                if (newPrice !== item.basePrice) {
                    priceOverrides[item.name] = newPrice;
                }
            }
        }

        await game.settings.set(MODULE_ID, "hiddenItems", hiddenItems);
        await game.settings.set(MODULE_ID, "saleItems", saleItems);
        await game.settings.set(MODULE_ID, "priceOverrides", priceOverrides);

        // Apply stock quantities if qtyMax > 0 and stock system is enabled
        const stockEnabled = game.settings.get(MODULE_ID, "stockEnabled");
        if (stockEnabled && qtyMax > 0) {
            const actor = getPartyActor();
            if (actor) {
                const stockKey = StockManager.getStockKey();
                const stockItems = actor.getFlag(MODULE_ID, `${stockKey}.items`) || {};
                const effectiveQtyMin = Math.max(1, qtyMin);
                const effectiveQtyMax = Math.max(effectiveQtyMin, qtyMax);

                for (const item of visibleItems) {
                    const qty = Math.floor(Math.random() * (effectiveQtyMax - effectiveQtyMin + 1)) + effectiveQtyMin;
                    const key = StockManager.sanitizeKey(item.uuid);
                    stockItems[key] = {
                        stockpile: { q: qty, r: qty, u: false }
                    };
                }

                const hiddenItemsForStock = shuffled.slice(numVisible);
                for (const item of hiddenItemsForStock) {
                    const key = StockManager.sanitizeKey(item.uuid);
                    stockItems[key] = {
                        stockpile: { q: 0, r: 0, u: false }
                    };
                }

                const version = actor.getFlag(MODULE_ID, `${stockKey}.version`) || 1;
                await actor.update({
                    [`flags.${MODULE_ID}.${stockKey}.items`]: stockItems,
                    [`flags.${MODULE_ID}.${stockKey}.version`]: version + 1
                });
            }
        }
    }

    /**
     * Randomize all categories at once
     */
    async _onRandomizeAll(event, target) {
        const confirm = await showStoreDialog({
            title: "Randomize All",
            icon: "fas fa-dice-d20",
            headerText: "DANGER ZONE",
            headerColor: "#D32F2F",
            message: "Are you sure you want to <b>RANDOMIZE ALL CATEGORIES</b>?",
            description: "This will overwrite current visibility, sales, and prices for all items."
        });

        if (!confirm) return;

        for (const row of this.element.querySelectorAll(".category-randomizer-row")) {
            await this._randomizeCategory(row.dataset.category, this._readRow(row));
        }
    }

    /**
     * Reset all items to visible (clear hidden, sales, and price overrides)
     */
    async _onResetAll(event, target) {
        const confirm = await showStoreDialog({
            title: "Reset All",
            icon: "fas fa-undo",
            headerText: "DANGER ZONE",
            headerColor: "#D32F2F",
            message: "Are you sure you want to <b>RESET ALL DATA</b>?",
            description: "This action cannot be undone. All items will become visible."
        });

        if (!confirm) return;

        await game.settings.set(MODULE_ID, "hiddenItems", {});
        await game.settings.set(MODULE_ID, "saleItems", {});
        await game.settings.set(MODULE_ID, "priceOverrides", {});
        await game.settings.set(MODULE_ID, "lockedItems", {});
    }
}
