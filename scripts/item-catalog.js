/*!
 * Daggerheart: Store
 * 2025 https://github.com/brunocalado
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License version 3.
 */

/**
 * What the store sells: the items of each category with their price and tier. The store window,
 * the sell tabs, negotiations and the stock defaults all read this list, so that they agree.
 */

import { PRICE_DATA, PACK_MAPPING } from "./price-data.js";
import { MODULE_ID, STANDARD_CATEGORIES, CATEGORY_ITEM_TYPE, CUSTOM_TAB } from "./store-constants.js";
import { extractPriceFromDescription, getItemTier, getOriginalName, getValidItemTypes } from "./store-utils.js";

const loadPack = async id => game.packs.get(id)?.getDocuments() ?? [];

/**
 * The items of a category as the store lists them, before sales and vendor modifiers. Hidden items
 * and tiers are included: hiding something from the store does not change what it is worth.
 * @param {string} category - Key of a standard category or of the Custom Tab
 * @param {(id: string) => Promise<Item[]>} [load] - Reads a compendium
 * @returns {Promise<{doc: Item, price: number, listPrice: number, tier: number}[]>} `listPrice` is
 *   the price without the GM's override
 */
export async function getCategoryItems(category, load = loadPack) {
    const setting = key => game.settings.get(MODULE_ID, key);
    const overrides = setting("priceOverrides");
    const withOverride = (doc, listPrice, tier) => ({ doc, price: overrides[doc.name] ?? listPrice, listPrice, tier });

    if (category === CUSTOM_TAB) {
        const packs = await Promise.all(setting("customTabCompendiums").map(id => load(id)));
        const types = getValidItemTypes();
        const names = new Set();
        return packs.flat()
            .filter(doc => types.includes(doc.type) && !names.has(doc.name) && names.add(doc.name))
            // The global multiplier is for the standard categories: these prices are the GM's own.
            .map(doc => withOverride(doc, extractPriceFromDescription(doc), getItemTier(doc)));
    }

    const systemPack = setting("useDefaultCompendiums") ? PACK_MAPPING[category] : null;
    const customPacks = setting("customCompendiums").filter(custom => custom.category === category);
    const packs = await Promise.all([systemPack, ...customPacks.map(custom => custom.pack)].map(id => load(id)));
    const multiplier = setting("priceModifier") / 100;
    const items = [];
    for (const doc of packs.flat()) {
        if (doc.type !== CATEGORY_ITEM_TYPE[category]) continue;
        if (doc.type === "weapon" && !!doc.system.secondary !== (category === "Secondary Weapons")) continue;

        const known = PRICE_DATA[category][getOriginalName(doc)];
        // One system compendium serves several categories, and the price table tells them apart.
        if (!known && doc.pack === systemPack) continue;
        const listPrice = Math.ceil((known?.price ?? extractPriceFromDescription(doc)) * multiplier);
        items.push(withOverride(doc, listPrice, known?.tier ?? getItemTier(doc)));
    }
    return items;
}

/**
 * Every item of the store by name, which is how an actor's items are matched to it. A name found at
 * two prices counts at the lowest, so that nothing sells for more than it costs.
 * Nothing is kept from one call to the next: a price from before the GM's last change would be worse
 * than reading the compendiums again.
 * @returns {Promise<Map<string, {doc: Item, price: number}>>}
 */
export async function buildStoreCatalogIndex() {
    const packs = new Map();
    const loadOnce = id => {
        if (!packs.has(id)) packs.set(id, loadPack(id));
        return packs.get(id);
    };
    const categories = [...STANDARD_CATEGORIES.map(category => category.key), CUSTOM_TAB];
    const lists = await Promise.all(categories.map(category => getCategoryItems(category, loadOnce)));

    const catalog = new Map();
    for (const item of lists.flat()) {
        const known = catalog.get(item.doc.name);
        if (!known || item.price < known.price) catalog.set(item.doc.name, item);
    }
    return catalog;
}
