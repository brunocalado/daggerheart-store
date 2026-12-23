/*!
 * Daggerheart: Store
 * 2025 https://github.com/brunocalado
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License version 3.
 */

/**
 * Shared constants for the Daggerheart Store module.
 * Centralizes category definitions, type mappings, and export keys
 * to avoid duplication across multiple application files.
 */

export const MODULE_ID = "daggerheart-store";

/**
 * Sell tab definition — prepended to the category list for non-GM players.
 * Uses an icon-only display to preserve the existing tab layout width.
 */
export const SELL_TAB = {
    id: "sell",
    label: "My Inventory",
    icon: "fa-sack-dollar",
    iconOnly: true
};

/**
 * Party inventory tab definition — prepended right after the sell tab for
 * non-GM players when a Party Actor is configured. Icon-only, same square
 * layout as SELL_TAB. Shows the Party Actor's items and lets players sell
 * them directly, mirroring the personal "My Inventory" tab.
 */
export const PARTY_SELL_TAB = {
    id: "party-sell",
    label: "Party Inventory",
    icon: "fa-users",
    iconOnly: true
};

/** Standard store categories with their display labels and data keys */
export const STANDARD_CATEGORIES = [
    { id: "primary", label: "Primary Weapons", key: "Primary Weapons" },
    { id: "secondary", label: "Secondary Weapons", key: "Secondary Weapons" },
    { id: "wheelchairs", label: "Wheelchairs", key: "Wheelchairs" },
    { id: "armors", label: "Armor", key: "Armors" },
    { id: "potions", label: "Potions", key: "Potions" },
    { id: "consumables", label: "Consumables", key: "Consumables" },
    { id: "loot", label: "Loot", key: "Loot" }
];

/** Key of the GM's own category, whose compendiums can mix every item type */
export const CUSTOM_TAB = "CustomTab";

/** Names of the tiers, by number */
export const TIER_LABELS = {
    1: "Tier 1 / Common",
    2: "Tier 2 / Uncommon",
    3: "Tier 3 / Rare",
    4: "Tier 4 / Legendary"
};

/** Maps category keys to the Foundry item type expected in that category */
export const CATEGORY_ITEM_TYPE = {
    "Primary Weapons": "weapon",
    "Secondary Weapons": "weapon",
    "Wheelchairs": "weapon",
    "Armors": "armor",
    "Potions": "consumable",
    "Consumables": "consumable",
    "Loot": "loot"
};

/** Base valid item types for store display */
export const VALID_ITEM_TYPES = ["weapon", "armor", "consumable", "loot"];

/** System compendiums excluded from custom compendium selection (already used by default tabs) */
export const EXCLUDED_SYSTEM_PACKS = [
    "daggerheart.classes",
    "daggerheart.subclasses",
    "daggerheart.domains",
    "daggerheart.ancestries",
    "daggerheart.communities",
    "daggerheart.weapons",
    "daggerheart.armors",
    "daggerheart.consumables",
    "daggerheart.loot",
    "daggerheart.beastforms",
    "daggerheart.transformations"
];

/** Icon mapping for category cards in config UI */
export const CATEGORY_ICONS = {
    "Primary Weapons": "fa-sword",
    "Secondary Weapons": "fa-bow-arrow",
    "Wheelchairs": "fa-wheelchair",
    "Armors": "fa-shield-halved",
    "Potions": "fa-flask-round-potion",
    "Consumables": "fa-utensils",
    "Loot": "fa-gem",
    [CUSTOM_TAB]: "fa-store"
};

/** Everything that makes one store different from another: saved in profiles and in exports. */
export const PROFILE_SETTINGS = [
    "storeName", "priceModifier", "allowedTiers", "hiddenCategories",
    "customCompendiums", "priceOverrides", "saleDiscount", "saleItems",
    "hiddenItems", "blockedSaleItems", "blockedPurchaseItems", "lockedItems",
    "epicItems", "epicIcon", "epicColor", "epicLabel", "epicEffect",
    "partyActorId", "customTabName", "customTabCompendiums", "customTabTierGroup",
    "useDefaultCompendiums", "sellRatio", "stockEnabled", "showStockQuantity", "randomizerSettings",
    "vendorName", "vendorDescription", "vendorImage", "vendorRelationships", "vendorRelationLevels",
    "vendorPresenceEnabled", "vendorPresenceModifier",
    "negotiationsEnabled"
];

/** Exports also carry the table's preferences, which stay the same from one profile to the next. */
export const EXPORTABLE_SETTINGS = [
    ...PROFILE_SETTINGS,
    "currencyMode", "chatPrivacy", "chatMessageStyle"
];

/** Settings stored as objects (used for merge logic during import) */
export const OBJECT_SETTINGS = [
    "allowedTiers", "hiddenCategories", "priceOverrides", "saleItems",
    "hiddenItems", "blockedSaleItems", "blockedPurchaseItems", "lockedItems",
    "epicItems", "randomizerSettings"
];

/** Settings stored as arrays (used for merge logic during import) */
export const ARRAY_SETTINGS = ["customCompendiums", "customTabCompendiums"];

/** Vendor relationship levels, and whether each raises or lowers prices */
export const VENDOR_RELATION_LEVELS = [
    { level: -2, label: "Hostile",     direction: "up",   emoji: "\u{1F621}", color: "#e74c3c" },
    { level: -1, label: "Distrustful", direction: "up",   emoji: "\u{1F612}", color: "#e67e22" },
    { level:  0, label: "Neutral",     direction: "none", emoji: "\u{1F610}", color: "#95a5a6" },
    { level:  1, label: "Friendly",    direction: "down", emoji: "\u{1F60A}", color: "#27ae60" },
    { level:  2, label: "Allied",      direction: "down", emoji: "\u{1F91D}", color: "#2980b9" }
];

/** Flag keys for per-item store metadata stored in flags.daggerheart-store.* */
export const STORE_FLAGS = {
    price:  "price",
    tier:   "tier",
    header: "header"
};

/** Flag key for the active negotiation state stored on the Party Actor */
export const NEGOTIATION_FLAG_KEY = "negotiation";

/**
 * Negotiation stage identifiers.
 * Represent the current turn in the buy/sell bargaining flow.
 */
export const NEGOTIATION_STAGES = Object.freeze({
    PENDING_GM:       "pending_gm",
    PENDING_PLAYER:   "pending_player",
    PENDING_GM_FINAL: "pending_gm_final"
});
