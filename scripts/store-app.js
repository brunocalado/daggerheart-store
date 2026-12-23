/*!
 * Daggerheart: Store
 * 2025 https://github.com/brunocalado
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License version 3.
 */

import { StockManager } from "./stock-manager.js";
import { StoreConfig } from "./store-config.js";
import { StoreRandomizer } from "./store-randomizer.js";
import {
    MODULE_ID, STANDARD_CATEGORIES, CUSTOM_TAB, SELL_TAB, PARTY_SELL_TAB, TIER_LABELS,
    VENDOR_RELATION_LEVELS, NEGOTIATION_FLAG_KEY, PROFILE_SETTINGS
} from "./store-constants.js";
import {
    getValidItemTypes, getItemHeader, getSystemCurrency, formatPrice, getActorWealth, deductGold, addGold,
    getChatWhisperRecipients, buildChatCard,
    getEpicTextColor, getEpicBgColor,
    showStoreDialog, readDialogForm, CANCEL_BUTTON, getUnidentifiedDisplayData, getPartyActor
} from "./store-utils.js";
import { queryDepositToParty, queryWithdrawFromParty, queryStartNegotiation, queryActOnNegotiation } from "./socket.js";
import { buyItem, sellItem, describeFailure } from "./transactions.js";
import { cleanDescriptionString, getItemDescription } from "./item-display.js";
import {
    getWeaponSummary, getArmorSummary, buildTooltipContent
} from "./item-stats.js";
import {
    getCompareCategory, getEquippedItem, buildComparisonData
} from "./item-comparison.js";
import { buildStoreCatalogIndex, getCategoryItems } from "./item-catalog.js";
import { getBuyPrice, getSellPrice } from "./vendor-pricing.js";

const { ApplicationV2, HandlebarsApplicationMixin, DialogV2 } = foundry.applications.api;
const { escapeHTML } = foundry.utils;

/**
 * Main Store Application (Application V2)
 */
export class DaggerheartStore extends HandlebarsApplicationMixin(ApplicationV2) {
    constructor(options) {
        super(options);
        this.searchQuery = "";
        // Non-GM players open directly on the sell tab (first tab in the list).
        // GMs do not have the sell tab, so they fall back to "primary".
        this.activeTab = game.user.isGM ? "primary" : "sell";
        /** @type {Object<string, boolean>} Per-user favorited items keyed by item name */
        this.favoritedItems = {};
        /** @type {boolean} Whether the favorites-only filter is active */
        this.showFavoritesOnly = false;
        this.options.window.title = game.settings.get(MODULE_ID, "storeName");
    }

    async _onFirstRender(context, options) {
        await super._onFirstRender(context, options);
        // The compare buttons depend on what the character has equipped. The store's window is one
        // instance that opens and closes many times, so it listens only while it is open.
        this._equipHook = Hooks.on("updateItem", (item, changes) => {
            if (item.parent && item.parent === game.user.character && changes.system?.equipped !== undefined) this.render();
        });
    }

    _onClose(options) {
        Hooks.off("updateItem", this._equipHook);
        super._onClose(options);
    }

    static DEFAULT_OPTIONS = {
        id: "daggerheart-store",
        tag: "form",
        window: {
            title: "Daggerheart: Store",
            icon: "fas fa-balance-scale",
            resizable: true,
            controls: []
        },
        position: { width: 950, height: 700 },
        classes: ["daggerheart-store"],
        actions: {
            buyItem: DaggerheartStore.prototype._onBuyItem,
            sellItem: DaggerheartStore.prototype._onSellItem,
            sellPartyItem: DaggerheartStore.prototype._onSellPartyItem,
            openConfig: DaggerheartStore.prototype._onOpenConfig,
            openRandomizer: DaggerheartStore.prototype._onOpenRandomizer,
            resetPrice: DaggerheartStore.prototype._onResetPrice,
            toggleSale: DaggerheartStore.prototype._onToggleSale,
            toggleHidden: DaggerheartStore.prototype._onToggleHidden,
            toggleBlockSale: DaggerheartStore.prototype._onToggleBlockSale,
            toggleBlockPurchase: DaggerheartStore.prototype._onToggleBlockPurchase,
            toggleLock: DaggerheartStore.prototype._onToggleLock,
            lockAllItems: DaggerheartStore.prototype._onLockAllItems,
            unlockAllItems: DaggerheartStore.prototype._onUnlockAllItems,
            markAllOnSale: DaggerheartStore.prototype._onMarkAllOnSale,
            removeAllFromSale: DaggerheartStore.prototype._onRemoveAllFromSale,
            showAllItems: DaggerheartStore.prototype._onShowAllItems,
            hideAllItems: DaggerheartStore.prototype._onHideAllItems,
            makeAllPurchasable: DaggerheartStore.prototype._onMakeAllPurchasable,
            disableAllPurchase: DaggerheartStore.prototype._onDisableAllPurchase,
            makeAllSellable: DaggerheartStore.prototype._onMakeAllSellable,
            disableAllSale: DaggerheartStore.prototype._onDisableAllSale,
            resetAllPrices: DaggerheartStore.prototype._onResetAllPrices,
            showToAll: DaggerheartStore.prototype._onShowToAll,
            showToPlayer: DaggerheartStore.prototype._onShowToPlayer,
            savePreset: DaggerheartStore.prototype._onSavePreset,
            loadPreset: DaggerheartStore.prototype._onLoadPreset,
            deletePreset: DaggerheartStore.prototype._onDeletePreset,
            transferFunds: DaggerheartStore.prototype._onTransferFunds,
            toggleEpic: DaggerheartStore.prototype._onToggleEpic,
            clearSearch: DaggerheartStore.prototype._onClearSearch,
            toggleFavorite: DaggerheartStore.prototype._onToggleFavorite,
            toggleFavoriteFilter: DaggerheartStore.prototype._onToggleFavoriteFilter,
            negotiateItem:     DaggerheartStore.prototype._onNegotiateItem,
            cancelNegotiation: DaggerheartStore.prototype._onCancelNegotiation
        }
    };

    static PARTS = {
        main: {
            template: "modules/daggerheart-store/templates/store.hbs",
            scrollable: [".content"]
        }
    };

    /**
     * Determines the border color for chat messages based on settings.
     * @param {string} type - The type of action: 'buy', 'sell', 'party', 'transfer'
     * @returns {string} Hex color code
     */
    _getBorderColor(type) {
        const style = game.settings.get(MODULE_ID, "chatMessageStyle");
        const defaultColor = "#C9A060";
        if (style !== "colored") return defaultColor;

        switch (type) {
            case "buy": return "#c0392b";
            case "sell": return "#27ae60";
            case "party": return "#2980b9";
            case "transfer": return "#8e44ad";
            default: return defaultColor;
        }
    }

    async render(options, _options) {
        const currencyMode = game.settings.get(MODULE_ID, "currencyMode");
        if (currencyMode === "update_all" && !game.user.isGM && game.user.character) {
             await this._handleCurrencyConversion(game.user.character);
        }
        return super.render(options, _options);
    }

    // --- Currency Conversion (update_all mode) ---

    async _handleCurrencyConversion(actor) {
        const gold = actor.system.gold || {};
        const handfuls = gold.handfuls || 0;
        const bags = gold.bags || 0;
        const chests = gold.chests || 0;

        if (handfuls <= 0 && bags <= 0 && chests <= 0) return;

        const coinsFromHandfuls = handfuls * 10;
        const coinsFromBags = bags * 100;
        const coinsFromChests = chests * 1000;
        const totalAdded = coinsFromHandfuls + coinsFromBags + coinsFromChests;

        const currentCoins = gold.coins || 0;
        const newCoins = currentCoins + totalAdded;

        await actor.update({
            "system.gold.handfuls": 0, "system.gold.bags": 0,
            "system.gold.chests": 0, "system.gold.coins": newCoins
        });

        const borderColor = "#C9A060";
        let detailLines = "";
        if (handfuls > 0) detailLines += `<li><i class="fas fa-hand-holding-usd"></i> ${handfuls} Handfuls \u2192 ${coinsFromHandfuls} Coins</li>`;
        if (bags > 0) detailLines += `<li><i class="fas fa-sack-dollar"></i> ${bags} Bags \u2192 ${coinsFromBags} Coins</li>`;
        if (chests > 0) detailLines += `<li><i class="fas fa-box-open"></i> ${chests} Chests \u2192 ${coinsFromChests} Coins</li>`;

        const body = `
            <p style="margin-bottom: 10px; font-family: 'Lato', sans-serif;">
                <strong>${escapeHTML(actor.name)}</strong> automatically exchanged treasures for coins.
            </p>
            <ul style="list-style: none; padding: 0; margin: 0; font-size: 0.9em; color: #ccc; text-align: left; display: inline-block;">
                ${detailLines}
            </ul>
            <hr style="border-color: #444; width: 100%; margin: 15px 0;">
            <p style="font-size: 1.2em; color: #d4af37; margin: 0;">
                <strong>+${totalAdded} Coins</strong>
            </p>
            <p style="font-size: 0.8em; color: #888; margin-top: 5px;">
                New Balance: ${newCoins}
            </p>`;

        const chatData = {
            user: game.user.id,
            speaker: ChatMessage.getSpeaker({ actor }),
            content: buildChatCard({ title: "Currency Exchange", borderColor, body }),
            sound: "sounds/dice.wav"
        };

        const whisperTo = getChatWhisperRecipients();
        if (whisperTo) chatData.whisper = whisperTo;

        await foundry.documents.ChatMessage.create(chatData);
    }

    /**
     * The template data of one item for sale.
     * @param {Item} doc
     * @param {Object} opts - The item's entry in the catalog, its `compareCategory`, and the
     *   settings and user data that are the same for every row
     * @returns {Object}
     */
    _buildItemData(doc, opts) {
        const {
            price, listPrice, tier, compareCategory, isGM, userActor, userGold, partyGold,
            hasPartyActor, saleItems, hiddenItems, blockedSaleItems, blockedPurchaseItems, lockedItems,
            epicItems, epicIcon, epicColor, epicLabel, epicEffect, bestTraits, favoritedItems
        } = opts;

        const finalPrice = getBuyPrice(doc.name, price, isGM ? null : userActor);
        const isPurchaseBlocked = blockedPurchaseItems[doc.name];
        const canBuyPersonal = !!userActor && userGold >= finalPrice && !isPurchaseBlocked;
        const canBuyParty = !!userActor && hasPartyActor && partyGold + userGold >= finalPrice && !isPurchaseBlocked;

        // Resolve masked display values for dh-unidentified integration.
        // Internal lookups (hiddenItems, blockedSaleItems, etc.) intentionally use doc.name so
        // GM-side visibility rules still target the real item name.
        const { isUnidentified, name: displayName, img: displayImg, maskedDescription } = getUnidentifiedDisplayData(doc);
        // Anything that comes from the item's stats would tell a player what it is.
        const statsHidden = isUnidentified && !isGM;

        let itemSummary = "";
        if (!statsHidden && doc.type === "weapon") itemSummary = getWeaponSummary(doc);
        else if (!statsHidden && doc.type === "armor") itemSummary = getArmorSummary(doc);

        let isRecommended = false;
        if (userActor && !isGM && !statsHidden && doc.type === "weapon") {
            const itemTrait = String(foundry.utils.getProperty(doc, "system.attack.roll.trait") || "").toLowerCase();
            if (itemTrait && bestTraits.includes(itemTrait)) isRecommended = true;
        }

        return {
            id: doc.id,
            uuid: doc.uuid,
            name: displayName,
            img: displayImg,
            description: maskedDescription === null
                ? buildTooltipContent(doc, getItemDescription(doc))
                : cleanDescriptionString(maskedDescription),
            price: finalPrice,
            originalPrice: price,
            isSale: saleItems[doc.name],
            isHidden: isGM && hiddenItems[doc.name],
            isSaleBlocked: isGM && blockedSaleItems[doc.name],
            isPurchaseBlocked: isGM && isPurchaseBlocked,
            isLocked: isGM && lockedItems[doc.name],
            isOverridden: price !== listPrice,
            canBuyPersonal,
            canBuyParty,
            itemSummary,
            isRecommended,
            header: getItemHeader(doc),
            tier: statsHidden ? null : tier,
            statsHidden,
            hasEquippedItem: !isGM && !statsHidden && !!getEquippedItem(userActor, compareCategory),
            compareCategory,
            isEpic: !!epicItems[doc.name],
            epicIcon, epicColor, epicLabel,
            epicTextColor: getEpicTextColor(epicColor),
            epicBgColor: epicItems[doc.name] ? getEpicBgColor(epicColor) : null,
            epicEffect,
            isFavorited: !isGM && !!favoritedItems[doc.name]
        };
    }

    /**
     * An actor's items as the sell tabs list them. Those that nothing gives a price come apart:
     * they can only be sold by negotiating.
     * @param {Actor} actor - The player's character or the Party Actor
     * @returns {Promise<{items: Object[], unpriced: Object[]}>} In alphabetical order
     */
    async _buildSellItems(actor) {
        const catalog = await buildStoreCatalogIndex();
        const blockedSaleItems = game.settings.get(MODULE_ID, "blockedSaleItems");
        const validTypes = getValidItemTypes();

        const items = [];
        const unpriced = [];
        for (const item of actor.items) {
            if (!validTypes.includes(item.type)) continue;

            const storeItem = catalog.get(item.name)?.doc;
            const sellPrice = getSellPrice(item, catalog);
            const { name, img, maskedDescription } = getUnidentifiedDisplayData(item);
            (sellPrice === null ? unpriced : items).push({
                name,
                img,
                description: maskedDescription === null
                    ? (storeItem ? getItemDescription(storeItem) : "")
                    : cleanDescriptionString(maskedDescription),
                sellPrice: sellPrice ?? 0,
                canSell: !blockedSaleItems[item.name],
                // The icon opens the character's own item: the catalog's copy would show what an
                // unidentified one really is.
                viewUuid: item.uuid,
                // For the stock. An item the store does not have has none to go back to.
                catalogUuid: storeItem?.uuid,
                itemId: item.id,
                quantity: item.system.quantity ?? 1
            });
        }

        items.sort((a, b) => a.name.localeCompare(b.name));
        unpriced.sort((a, b) => a.name.localeCompare(b.name));
        return { items, unpriced };
    }

    /**
     * Fetches stock data for an item and returns stock-related fields.
     * @param {string} uuid - The item UUID
     * @param {boolean} stockEnabled - Whether stock system is active
     * @param {boolean} showStockQuantity - Whether to show exact quantities
     * @returns {Promise<Object>} Stock fields to merge into item data
     */
    async _getStockFields(uuid, stockEnabled, showStockQuantity) {
        if (!stockEnabled) {
            return { stockQuantity: null, stockStatus: "available", stockUnlimited: false, stockEnabled: false, showStockQty: showStockQuantity };
        }
        const stockUnlimited = StockManager.isUnlimited(uuid);
        const qty = await StockManager.getStock(uuid);
        let stockQuantity = null;
        let stockStatus = "available";
        if (qty !== null) {
            stockQuantity = qty;
            if (qty === 0) stockStatus = "out";
            else if (qty <= 5) stockStatus = "low";
        }
        return { stockQuantity, stockStatus, stockUnlimited, stockEnabled: true, showStockQty: showStockQuantity };
    }

    /**
     * Separates hidden items into a dedicated group at the bottom (GM only).
     * @param {Array} groups - The item groups array
     * @param {boolean} isGM - Whether the current user is GM
     * @returns {Array} Modified groups array
     */
    _separateHiddenGroup(groups, isGM) {
        if (!isGM || groups.length === 0) return groups;

        const hiddenGroup = { id: "hidden", label: "Hidden Items", isHiddenGroup: true, items: [] };
        for (const group of groups) {
            const hidden = group.items.filter(i => i.isHidden);
            if (hidden.length > 0) {
                group.items = group.items.filter(i => !i.isHidden);
                hiddenGroup.items.push(...hidden);
            }
        }
        const filtered = groups.filter(g => g.items.length > 0);
        if (hiddenGroup.items.length > 0) {
            hiddenGroup.items.sort((a, b) => a.name.localeCompare(b.name));
            filtered.push(hiddenGroup);
        }
        return filtered.length > 0 ? filtered : [{ id: "all", label: "", items: [] }];
    }

    // --- _prepareContext ---

    async _prepareContext(options) {
        this.options.window.title = game.settings.get(MODULE_ID, "storeName");

        const userActor = game.user.character;
        const isGM = game.user.isGM;

        // Sync favorites from flags at the start of every render cycle
        // so _prepareContext and _applyRowFilters use the same authoritative state
        if (!isGM) {
            this.favoritedItems = game.user.getFlag(MODULE_ID, "favorites") ?? {};
        }

        const hasActor = !!userActor;

        const partyActorId = game.settings.get(MODULE_ID, "partyActorId");
        let partyActor = partyActorId ? game.actors.get(partyActorId) : null;

        // All party actor writes are delegated to the GM via CONFIG.queries (socket.js),
        // so players only need Observer access (the default) to read gold data.
        // No ownership check needed here.
        let hasPartyActor = !!partyActor;

        // The Party Inventory tab lists (and lets players delete) the actor's items
        // directly in the UI, so it requires actual Owner permission — Observer access
        // is not enough to justify showing it, even though the delete itself is
        // delegated to the GM query.
        const hasPartyActorOwnership = hasPartyActor && partyActor.isOwner;

        const userGold = userActor ? getActorWealth(userActor) : 0;
        const partyGold = partyActor ? getActorWealth(partyActor) : 0;

        const storeProfiles = game.settings.get(MODULE_ID, "storeProfiles") || { "Default": {} };
        const currentProfile = game.settings.get(MODULE_ID, "currentProfile") || "Default";
        const profileKeys = Object.keys(storeProfiles);
        if (!profileKeys.includes("Default")) profileKeys.unshift("Default");


        let bestTraits = [];
        if (hasActor && !isGM) {
            const traitKeys = ["agility", "strength", "finesse", "instinct", "presence", "knowledge"];
            let maxVal = -Infinity;
            traitKeys.forEach(t => {
                const val = foundry.utils.getProperty(userActor, `system.traits.${t}.value`) || 0;
                if (val > maxVal) maxVal = val;
            });
            if (maxVal > -Infinity) {
                bestTraits = traitKeys.filter(t => {
                    const val = foundry.utils.getProperty(userActor, `system.traits.${t}.value`) || 0;
                    return val === maxVal;
                });
            }
        }

        const context = {
            isGM, hasActor,
            actorName: userActor ? userActor.name : "None",
            hasPartyActor,
            userGold, partyGold,
            tabs: {},
            categories: [],
            searchQuery: this.searchQuery,
            activeTab: this.activeTab,
            presets: profileKeys,
            currentProfile,
            epicIcon: game.settings.get(MODULE_ID, "epicIcon"),
            showFavoritesOnly: this.showFavoritesOnly
        };

        // Vendor identity for player header
        const vendorName = game.settings.get(MODULE_ID, "vendorName") ?? "";
        const vendorImage = game.settings.get(MODULE_ID, "vendorImage") ?? "";
        const vendorDescription = game.settings.get(MODULE_ID, "vendorDescription") ?? "";

        const relationLevel = game.settings.get(MODULE_ID, "vendorRelationships")[userActor?.id] ?? 0;
        const relation = isGM || !userActor
            ? null
            : VENDOR_RELATION_LEVELS.find(({ level }) => level === Number(relationLevel));

        Object.assign(context, {
            vendorName,
            vendorImage,
            vendorDescription,
            vendorRelationLabel: relation ? `${relation.emoji} ${relation.label}` : "",
            vendorRelationColor: relation?.color,
            hasVendorIdentity: !!vendorName
        });

        // Load all needed settings once
        const allowedTiers = game.settings.get(MODULE_ID, "allowedTiers");
        const hiddenCategories = game.settings.get(MODULE_ID, "hiddenCategories");
        const saleItems = game.settings.get(MODULE_ID, "saleItems") || {};
        const hiddenItems = game.settings.get(MODULE_ID, "hiddenItems") || {};
        const blockedSaleItems = game.settings.get(MODULE_ID, "blockedSaleItems") || {};
        const blockedPurchaseItems = game.settings.get(MODULE_ID, "blockedPurchaseItems") || {};
        const lockedItems = game.settings.get(MODULE_ID, "lockedItems") || {};
        const epicItems = game.settings.get(MODULE_ID, "epicItems") || {};
        const epicIcon = game.settings.get(MODULE_ID, "epicIcon");
        const epicColor = game.settings.get(MODULE_ID, "epicColor");
        const epicLabel = game.settings.get(MODULE_ID, "epicLabel");
        const epicEffect = game.settings.get(MODULE_ID, "epicEffect");

        // Stock writes go via GM query, so only require that a party actor is configured —
        // not that the player holds write ownership on it. `partyActor` is already resolved above.
        const stockEnabled = game.settings.get(MODULE_ID, "stockEnabled") && !!partyActor;
        const showStockQuantity = game.settings.get(MODULE_ID, "showStockQuantity");

        // Negotiation feature — requires Party Actor and the feature toggle to be on.
        const negotiationsEnabled = game.settings.get(MODULE_ID, "negotiationsEnabled") && !!partyActor;
        const negotiation = partyActor?.getFlag(MODULE_ID, NEGOTIATION_FLAG_KEY) ?? null;
        Object.assign(context, {
            negotiationsEnabled,
            // Only expose the active indicator to the GM (used by the force-cancel button).
            negotiationActive: isGM && !!negotiation
        });

        // Shared options object for _buildItemData
        const sharedOpts = {
            isGM, userActor, userGold, partyGold, hasPartyActor, saleItems, hiddenItems, blockedSaleItems,
            blockedPurchaseItems, lockedItems, epicItems, epicIcon, epicColor, epicLabel, epicEffect,
            bestTraits, favoritedItems: this.favoritedItems
        };

        let categories = foundry.utils.deepClone(STANDARD_CATEGORIES);

        const customTabCompendiums = game.settings.get(MODULE_ID, "customTabCompendiums") || [];
        const customTabName = game.settings.get(MODULE_ID, "customTabName");
        const customTabTierGroup = game.settings.get(MODULE_ID, "customTabTierGroup");

        const hasCustomTab = customTabCompendiums.some(p => p && p.trim() !== "");
        if (hasCustomTab) {
            categories.push({ id: "custom-tab", label: customTabName || "General", key: CUSTOM_TAB });
        }

        categories = categories.filter(c => !hiddenCategories[c.key]);

        // Prepend the sell tab(s) for non-GM players. Neither is compendium-based,
        // so they are never subject to hiddenCategories. Order: My Inventory, then
        // Party Inventory (only when a Party Actor is configured).
        const leadingTabs = [];
        if (!isGM && hasActor) leadingTabs.push({ ...SELL_TAB });
        if (!isGM && hasPartyActorOwnership) leadingTabs.push({ ...PARTY_SELL_TAB });
        categories.unshift(...leadingTabs);

        context.categories = categories;
        // Default sell items — populated below when the corresponding tab is active.
        context.sellItems = [];
        context.sellItemsUnpriced = [];
        context.partySellItems = [];
        context.partySellItemsUnpriced = [];

        if (categories.length > 0) {
            const currentTabExists = categories.find(c => c.id === this.activeTab);
            if (!currentTabExists) {
                this.activeTab = categories[0].id;
                context.activeTab = this.activeTab;
            }
        }

        for (const cat of categories) {
            // OPTIMIZATION: Only process the active tab
            if (cat.id !== this.activeTab) {
                context.tabs[cat.id] = [];
                continue;
            }

            if (cat.id === "sell") {
                const { items, unpriced } = await this._buildSellItems(userActor);
                context.sellItems = items;
                context.sellItemsUnpriced = unpriced;
                context.tabs[cat.id] = [];
                continue;
            }

            if (cat.id === "party-sell") {
                const { items, unpriced } = await this._buildSellItems(partyActor);
                context.partySellItems = items;
                context.partySellItemsUnpriced = unpriced;
                context.tabs[cat.id] = [];
                continue;
            }

            const isCustomTab = cat.key === CUSTOM_TAB;
            const visibleTiers = allowedTiers[cat.key] || { 1: true, 2: true, 3: true, 4: true };
            const rows = [];
            for (const { doc, price, listPrice, tier } of await getCategoryItems(cat.key)) {
                if (hiddenItems[doc.name] && !isGM) continue;
                if (!isCustomTab && !visibleTiers[tier]) continue;

                rows.push({
                    ...this._buildItemData(doc, {
                        ...sharedOpts, price, listPrice, tier,
                        compareCategory: isCustomTab ? getCompareCategory(doc) : cat.id
                    }),
                    ...await this._getStockFields(doc.uuid, stockEnabled, showStockQuantity)
                });
            }
            context.tabs[cat.id] = this._separateHiddenGroup(this._groupItems(rows, !isCustomTab || customTabTierGroup), isGM);
        }

        return context;
    }

    /**
     * Groups a category's rows by tier and header. A row without a tier is an unidentified item, for
     * a player: its tier is one of the things they do not know.
     * @param {Array} items - The rows
     * @param {boolean} useTierGrouping - Whether to group by tier
     * @returns {Array} Groups array
     */
    _groupItems(items, useTierGrouping) {
        const groups = [];

        if (useTierGrouping) {
            const tierGroupMap = {};
            const noTierHeaderGroups = {};
            const noTierNoHeaderItems = [];

            for (const item of items) {
                if (item.tier !== null) {
                    const suffix = item.header ? ` - ${item.header}` : "";
                    const groupKey = `tier-${item.tier}${suffix}`;
                    const groupLabel = `${TIER_LABELS[item.tier]}${suffix}`;
                    if (!tierGroupMap[groupKey]) tierGroupMap[groupKey] = { id: groupKey, label: groupLabel, tier: item.tier, items: [] };
                    tierGroupMap[groupKey].items.push(item);
                } else if (item.header) {
                    if (!noTierHeaderGroups[item.header]) noTierHeaderGroups[item.header] = [];
                    noTierHeaderGroups[item.header].push(item);
                } else {
                    noTierNoHeaderItems.push(item);
                }
            }

            Object.values(tierGroupMap)
                .sort((a, b) => a.tier - b.tier || a.label.localeCompare(b.label))
                .forEach(group => { group.items.sort((a, b) => a.name.localeCompare(b.name)); groups.push(group); });

            Object.keys(noTierHeaderGroups).sort().forEach(header => {
                noTierHeaderGroups[header].sort((a, b) => a.name.localeCompare(b.name));
                groups.push({ id: header, label: header, items: noTierHeaderGroups[header] });
            });

            if (noTierNoHeaderItems.length > 0) {
                noTierNoHeaderItems.sort((a, b) => a.name.localeCompare(b.name));
                groups.push({ id: "no-header", label: groups.length > 0 ? "Other" : "", items: noTierNoHeaderItems });
            }
        } else {
            const headerGroups = {};
            const noHeaderItems = [];
            for (const item of items) {
                if (item.header) {
                    if (!headerGroups[item.header]) headerGroups[item.header] = [];
                    headerGroups[item.header].push(item);
                } else {
                    noHeaderItems.push(item);
                }
            }
            if (noHeaderItems.length > 0) {
                noHeaderItems.sort((a, b) => a.name.localeCompare(b.name));
                groups.push({ id: "no-header", label: Object.keys(headerGroups).length > 0 ? "Other" : "", items: noHeaderItems });
            }
            Object.keys(headerGroups).sort().forEach(header => {
                headerGroups[header].sort((a, b) => a.name.localeCompare(b.name));
                groups.push({ id: header, label: header, items: headerGroups[header] });
            });
        }

        return groups;
    }

    // --- _onRender ---

    _onRender(context, options) {
        super._onRender(context, options);
        const html = this.element;

        if (this.window) this.window.title = this.options.window.title;

        this._setupSearchInputs(html);
        this._setupSliders(html);
        this._setupPriceInputs(html);
        this._setupStockInputs(html);
        this._setupItemImages(html);
        this._setupDescriptionTooltips(html);
        this._setupComparisonTooltips(html);
        this._setupVendorTooltip(html);
        this._setupTabSwitching(html);
    }

    _setupSearchInputs(html) {
        const searchInputs = html.querySelectorAll(".store-search");
        searchInputs.forEach(searchInput => {
            searchInput.value = this.searchQuery;
            const tabContent = searchInput.closest(".tab");
            if (tabContent) this._applyRowFilters(tabContent);
            searchInput.addEventListener("input", (e) => {
                this.searchQuery = e.target.value;
                const tab = e.target.closest(".tab");
                if (tab) this._applyRowFilters(tab);
            });
        });
    }

    _setupSliders(html) {
        const sliders = html.querySelectorAll("input[type='range']");
        sliders.forEach(range => {
            const display = range.nextElementSibling;
            if (display && display.classList.contains("range-value")) {
                range.addEventListener("input", (e) => { display.innerText = `${e.target.value}%`; });
            }
        });
    }

    _setupPriceInputs(html) {
        const priceInputs = html.querySelectorAll(".gm-price-input");
        priceInputs.forEach(input => {
            input.addEventListener("change", this._onPriceOverrideChange.bind(this));
        });
    }

    _setupStockInputs(html) {
        const stockInputs = html.querySelectorAll(".gm-stock-input");
        stockInputs.forEach(input => {
            input.addEventListener("change", async (e) => {
                const itemUuid = e.target.dataset.uuid;
                const value = e.target.value.trim();
                if (value === "" || value === "\u221E") {
                    await StockManager.setStock(itemUuid, 0, true);
                } else {
                    const qty = parseInt(value);
                    if (!isNaN(qty) && qty >= 0) await StockManager.setStock(itemUuid, qty, false);
                }
            });
        });
    }

    _setupItemImages(html) {
        const itemImages = html.querySelectorAll(".item-image");
        itemImages.forEach(img => {
            img.addEventListener("click", async (e) => {
                const uuid = e.currentTarget.dataset.uuid;
                if (!uuid) return;
                const doc = await fromUuid(uuid);
                if (doc && doc.sheet) doc.sheet.render(true);
            });
        });
    }

    _setupDescriptionTooltips(html) {
        const itemNames = html.querySelectorAll(".store-item-name[data-item-desc]");
        let tooltipTimeout = null;

        itemNames.forEach(nameEl => {
            nameEl.addEventListener("mouseenter", (e) => {
                const text = e.currentTarget.dataset.itemDesc;
                if (!text) return;
                const target = e.currentTarget;
                if (tooltipTimeout) clearTimeout(tooltipTimeout);

                tooltipTimeout = setTimeout(async () => {
                    document.querySelectorAll(".daggerheart-store-tooltip").forEach(t => t.remove());

                    // References become plain text: nobody can click a link in a tooltip that
                    // disappears when the mouse moves.
                    let resolvedText = text;
                    const uuidPattern = /@UUID\[([^\]]+)\](?:\{([^}]+)\})?/g;
                    const matches = [...text.matchAll(uuidPattern)];
                    for (const match of matches) {
                        const [full, uuid, label] = match;
                        if (label) {
                            resolvedText = resolvedText.replace(full, label);
                        } else {
                            try {
                                const doc = await fromUuid(uuid);
                                resolvedText = resolvedText.replace(full, escapeHTML(doc?.name ?? uuid));
                            } catch {
                                resolvedText = resolvedText.replace(full, uuid);
                            }
                        }
                    }

                    const tooltip = document.createElement("div");
                    tooltip.className = "daggerheart-store-tooltip";
                    tooltip.innerHTML = foundry.utils.cleanHTML(resolvedText);
                    document.body.appendChild(tooltip);

                    const rect = target.getBoundingClientRect();
                    tooltip.style.left = `${rect.left}px`;
                    tooltip.style.top = `${rect.bottom + 8}px`;

                    const tooltipRect = tooltip.getBoundingClientRect();
                    if (tooltipRect.right > window.innerWidth - 10) tooltip.style.left = `${window.innerWidth - tooltipRect.width - 10}px`;
                    if (tooltipRect.bottom > window.innerHeight - 10) tooltip.style.top = `${rect.top - tooltipRect.height - 8}px`;
                }, 600);
            });

            nameEl.addEventListener("mouseleave", () => {
                if (tooltipTimeout) { clearTimeout(tooltipTimeout); tooltipTimeout = null; }
                document.querySelectorAll(".daggerheart-store-tooltip").forEach(t => t.remove());
            });
        });
    }

    /**
     * Sets up the vendor identity tooltip on hover over the info trigger icon.
     * Displays vendor image, name, HTML description, and player relationship status.
     * @param {HTMLElement} html - The root element of the rendered application
     */
    _setupVendorTooltip(html) {
        const trigger = html.querySelector(".vendor-info-trigger");
        if (!trigger) return;

        let tooltipEl = null;
        let showTimeout = null;

        trigger.addEventListener("mouseenter", () => {
            if (showTimeout) clearTimeout(showTimeout);
            showTimeout = setTimeout(async () => {
                document.querySelectorAll(".vendor-info-tooltip").forEach(t => t.remove());

                const templateData = {
                    vendorName:          trigger.dataset.vendorName     ?? "",
                    vendorImage:         trigger.dataset.vendorImage    ?? "",
                    vendorDescription:   foundry.utils.cleanHTML(trigger.dataset.vendorDesc ?? ""),
                    vendorRelationLabel: trigger.dataset.vendorRelation ?? "",
                    vendorRelationColor: trigger.dataset.vendorRelationColor ?? "#95a5a6"
                };

                const templatePath = "modules/daggerheart-store/templates/partials/vendor-tooltip.hbs";
                const tooltipHtml = await foundry.applications.handlebars.renderTemplate(templatePath, templateData);

                const container = document.createElement("div");
                container.innerHTML = tooltipHtml;
                tooltipEl = container.firstElementChild;
                document.body.appendChild(tooltipEl);

                // Position identical to comparison tooltip
                const rect    = trigger.getBoundingClientRect();
                const tipRect = tooltipEl.getBoundingClientRect();
                let top  = rect.top - tipRect.height - 10;
                if (top < 10) top = rect.bottom + 10;
                let left = rect.left + (rect.width / 2) - (tipRect.width / 2);
                if (left < 10) left = 10;
                if (left + tipRect.width > window.innerWidth - 10) left = window.innerWidth - tipRect.width - 10;

                tooltipEl.style.position = "fixed";
                tooltipEl.style.left     = `${left}px`;
                tooltipEl.style.top      = `${top}px`;
                tooltipEl.style.zIndex   = "10000";
            }, 400);
        });

        trigger.addEventListener("mouseleave", () => {
            if (showTimeout) { clearTimeout(showTimeout); showTimeout = null; }
            if (tooltipEl)   { tooltipEl.remove(); tooltipEl = null; }
        });
    }

    _setupComparisonTooltips(html) {
        const compareBtns = html.querySelectorAll(".compare-btn");
        let compareTooltipTimeout = null;
        let compareTooltipRemoveTimeout = null;

        compareBtns.forEach(btn => {
            btn.addEventListener("mouseenter", async (e) => {
                const target = e.currentTarget;
                const itemUuid = target.dataset.itemUuid;
                const category = target.dataset.category;
                const actor = game.user.character;
                if (!actor) return;

                if (compareTooltipTimeout) clearTimeout(compareTooltipTimeout);
                if (compareTooltipRemoveTimeout) clearTimeout(compareTooltipRemoveTimeout);

                compareTooltipTimeout = setTimeout(async () => {
                    document.querySelectorAll(".dhs-comparison-tooltip").forEach(t => t.remove());

                    const comparisonData = await buildComparisonData(itemUuid, category, actor);
                    if (!comparisonData) return;

                    const templatePath = "modules/daggerheart-store/templates/item-comparison.hbs";
                    const tooltipHtml = await foundry.applications.handlebars.renderTemplate(templatePath, comparisonData);

                    const tooltipContainer = document.createElement("div");
                    tooltipContainer.innerHTML = tooltipHtml;
                    const tooltip = tooltipContainer.firstElementChild;
                    document.body.appendChild(tooltip);

                    const rect = target.getBoundingClientRect();
                    const tooltipRect = tooltip.getBoundingClientRect();
                    let top = rect.top - tooltipRect.height - 10;
                    if (top < 10) top = rect.bottom + 10;
                    let left = rect.left + (rect.width / 2) - (tooltipRect.width / 2);
                    if (left < 10) left = 10;
                    if (left + tooltipRect.width > window.innerWidth - 10) left = window.innerWidth - tooltipRect.width - 10;
                    if (top + tooltipRect.height > window.innerHeight - 10) top = window.innerHeight - tooltipRect.height - 10;

                    tooltip.style.position = "fixed";
                    tooltip.style.left = `${left}px`;
                    tooltip.style.top = `${top}px`;
                    tooltip.style.zIndex = "10000";

                    tooltip.addEventListener("mouseenter", () => {
                        if (compareTooltipRemoveTimeout) { clearTimeout(compareTooltipRemoveTimeout); compareTooltipRemoveTimeout = null; }
                    });
                    tooltip.addEventListener("mouseleave", () => {
                        compareTooltipRemoveTimeout = setTimeout(() => { tooltip.remove(); }, 200);
                    });
                }, 400);
            });

            btn.addEventListener("mouseleave", () => {
                if (compareTooltipTimeout) { clearTimeout(compareTooltipTimeout); compareTooltipTimeout = null; }
                compareTooltipRemoveTimeout = setTimeout(() => {
                    document.querySelectorAll(".dhs-comparison-tooltip").forEach(t => t.remove());
                }, 200);
            });
        });
    }

    _setupTabSwitching(html) {
        const tabs = html.querySelectorAll(".sheet-tabs .item");
        tabs.forEach(tab => {
            tab.addEventListener("click", (e) => {
                e.preventDefault();
                const tabId = e.currentTarget.dataset.tab;
                if (this.activeTab !== tabId) {
                    this.activeTab = tabId;
                    this.render();
                }
            });
        });

        if (!html.querySelector(".sheet-tabs .item.active")) {
            let targetTab = html.querySelector(`.sheet-tabs .item[data-tab="${this.activeTab}"]`);
            let targetContent = html.querySelector(`.content .tab[data-tab="${this.activeTab}"]`);
            if (!targetTab && tabs.length > 0) {
                targetTab = tabs[0];
                targetContent = html.querySelector(".content .tab");
            }
            if (targetTab) targetTab.classList.add("active");
            if (targetContent) {
                targetContent.classList.add("active");
                targetContent.style.display = "block";
            }
        }
    }

    /**
     * Applies combined search text and favorites filter to item rows via DOM manipulation.
     * Called from _setupSearchInputs, clearSearch, toggleFavorite, and toggleFavoriteFilter.
     * @param {HTMLElement} tabContent - The .tab container element
     */
    _applyRowFilters(tabContent) {
        const query = tabContent.querySelector(".store-search")?.value.toLowerCase() ?? "";
        const favs = this.favoritedItems ?? {};
        const rows = tabContent.querySelectorAll(".store-row");
        rows.forEach(row => {
            const name = row.querySelector(".store-item-name")?.innerText.toLowerCase() ?? "";
            const matchesSearch = name.includes(query);
            const matchesFav = !this.showFavoritesOnly || !!favs[row.dataset.itemName];
            row.style.display = (matchesSearch && matchesFav) ? "flex" : "none";
        });
    }

    _onClearSearch(event, target) {
        this.searchQuery = "";
        const container = target.closest(".search-container");
        const input = container?.querySelector(".store-search");
        if (input) input.value = "";
        const tabContent = target.closest(".tab");
        if (tabContent) this._applyRowFilters(tabContent);
    }

    // --- Favorites Actions (Players Only) ---

    /**
     * Toggles an item's favorited state in user flags and updates the DOM.
     * Triggered by the bookmark button on each item row (data-action="toggleFavorite").
     * @param {Event} event - The click event
     * @param {HTMLElement} target - The button element with data-item-name
     */
    async _onToggleFavorite(event, target) {
        const itemName = target.dataset.itemName;
        if (!itemName) return;

        const current = foundry.utils.deepClone(game.user.getFlag(MODULE_ID, "favorites") ?? {});
        const isCurrentlyFavorited = !!current[itemName];

        if (isCurrentlyFavorited) {
            // Must unsetFlag on the specific sub-path — setFlag with a missing key does NOT delete it
            await game.user.unsetFlag(MODULE_ID, `favorites.${itemName}`);
            delete current[itemName];
        } else {
            current[itemName] = true;
            await game.user.setFlag(MODULE_ID, "favorites", current);
        }

        this.favoritedItems = current;
        target.classList.toggle("active", !isCurrentlyFavorited);

        if (this.showFavoritesOnly) {
            const tabContent = target.closest(".tab");
            if (tabContent) this._applyRowFilters(tabContent);
        }
    }

    /**
     * Toggles the favorites-only filter and re-applies row visibility.
     * Triggered by the filter button in the search bar (data-action="toggleFavoriteFilter").
     * @param {Event} event - The click event
     * @param {HTMLElement} target - The filter button element
     */
    _onToggleFavoriteFilter(event, target) {
        this.showFavoritesOnly = !this.showFavoritesOnly;
        target.classList.toggle("active", this.showFavoritesOnly);
        const tabContent = target.closest(".tab");
        if (tabContent) this._applyRowFilters(tabContent);
    }

    // --- Buy / Sell / Transfer Actions ---

    async _onBuyItem(event, target) {
        const itemUuid = target.dataset.uuid;
        const itemPrice = parseInt(target.dataset.price);
        const itemName = target.dataset.name;
        const buySource = target.dataset.source;
        const userActor = game.user.character;
        if (!userActor) return ui.notifications.error("You need an assigned character.");
        // buyItem checks this too; here it spares the player the split payment dialog.
        if (!game.users.activeGM) return ui.notifications.error(describeFailure("no_gm"));

        if (buySource === "party") {
            const partyActor = getPartyActor();
            if (!partyActor) return ui.notifications.error("Party Actor is not configured.");
            return this._handleSplitPurchase(itemUuid, itemName, itemPrice, userActor, partyActor);
        }

        await this._executePurchase({
            itemUuid, itemName, price: itemPrice,
            recipient: userActor,
            payers: [{ actor: userActor, amount: itemPrice }]
        });
    }

    async _onSellItem(event, target) {
        if (target.disabled) return;

        const itemName = target.dataset.name;
        const itemUuid = target.dataset.uuid;
        const itemId = target.dataset.itemId;
        const sellPrice = parseInt(target.dataset.price);
        const userActor = game.user.character;
        if (!userActor) return ui.notifications.error("You need an assigned character to sell items.");

        const blockedSaleItems = game.settings.get(MODULE_ID, "blockedSaleItems") || {};
        if (blockedSaleItems[itemName]) return ui.notifications.warn("This item cannot be sold.");

        if (!await this._executeSale({ seller: userActor, itemId, itemUuid, price: sellPrice })) return;

        const borderColor = this._getBorderColor("sell");
        const body = `
            <span style="color: #ffffff; font-size: 1.1em; font-weight: bold; font-family: 'Lato', sans-serif;">
                <strong>${escapeHTML(userActor.name)}</strong> sold <strong>${escapeHTML(itemName)}</strong>
            </span>
            <span style="color: #d4af37; font-size: 1.2em; font-weight: bold; margin-top: 10px;">
                +${formatPrice(sellPrice)}
            </span>`;

        const chatData = {
            content: buildChatCard({ title: "Item Sold", borderColor, body }),
            speaker: ChatMessage.getSpeaker({ actor: userActor })
        };
        const whisperTo = getChatWhisperRecipients();
        if (whisperTo) chatData.whisper = whisperTo;
        await foundry.documents.ChatMessage.create(chatData);

        if (game.audio) foundry.audio.AudioHelper.play({ src: "modules/daggerheart-store/assets/audio/coins.mp3", volume: 0.8, loop: false }, false);
        this.render();
    }

    /**
     * Sells an item out of the configured Party Actor's inventory.
     * Mirrors `_onSellItem`, but the sale proceeds are credited to the party's own wealth.
     * Called from `data-action="sellPartyItem"` in the party inventory tab.
     * @param {PointerEvent} event
     * @param {HTMLElement}  target
     */
    async _onSellPartyItem(event, target) {
        if (target.disabled) return;

        const itemName = target.dataset.name;
        const itemUuid = target.dataset.uuid;
        const itemId = target.dataset.itemId;
        const sellPrice = parseInt(target.dataset.price);

        const partyActor = getPartyActor();
        if (!partyActor) return ui.notifications.error("Party Actor is not configured.");
        // Mirrors the Party Inventory tab's visibility rule — the tab is only rendered
        // for Owners, but re-check here in case permission was revoked mid-session.
        if (!partyActor.isOwner) return ui.notifications.error("You no longer have permission to sell from the party inventory.");

        const blockedSaleItems = game.settings.get(MODULE_ID, "blockedSaleItems") || {};
        if (blockedSaleItems[itemName]) return ui.notifications.warn("This item cannot be sold.");

        if (!await this._executeSale({ seller: partyActor, itemId, itemUuid, price: sellPrice })) return;

        const borderColor = this._getBorderColor("sell");
        const sellerName = game.user.character?.name ?? game.user.name;
        const body = `
            <span style="color: #ffffff; font-size: 1.1em; font-weight: bold; font-family: 'Lato', sans-serif;">
                <strong>${escapeHTML(sellerName)}</strong> sold <strong>${escapeHTML(itemName)}</strong> from the party inventory
            </span>
            <span style="color: #d4af37; font-size: 1.2em; font-weight: bold; margin-top: 10px;">
                +${formatPrice(sellPrice)}
            </span>`;

        const chatData = {
            content: buildChatCard({ title: "Item Sold", borderColor, body }),
            speaker: ChatMessage.getSpeaker({ actor: game.user.character ?? partyActor })
        };
        const whisperTo = getChatWhisperRecipients();
        if (whisperTo) chatData.whisper = whisperTo;
        await foundry.documents.ChatMessage.create(chatData);

        if (game.audio) foundry.audio.AudioHelper.play({ src: "modules/daggerheart-store/assets/audio/coins.mp3", volume: 0.8, loop: false }, false);
        this.render();
    }

    /**
     * Sells one unit of an item and tells the user when that was not possible.
     * @param {object} sale - See `sellItem`
     * @returns {Promise<boolean>} Whether the item was sold
     */
    async _executeSale(sale) {
        const result = await sellItem(sale);
        if (!result.ok) {
            ui.notifications.error(describeFailure(result.reason));
            this.render();
        } else if (!result.stockUpdated) {
            ui.notifications.warn("The item was sold, but the store's stock could not be updated.");
        }
        return result.ok;
    }

    // ---------------------------------------------------------------
    // Negotiation
    // ---------------------------------------------------------------

    /**
     * Opens the PlayerNegotiationApp after prompting the player for an initial offer.
     * Called from `data-action="negotiateItem"` on buy and sell item rows.
     * @param {PointerEvent} event
     * @param {HTMLElement}  target
     */
    async _onNegotiateItem(event, target) {
        if (!game.settings.get(MODULE_ID, "negotiationsEnabled")) return;
        if (game.user.isGM) return;

        const itemUuid  = target.dataset.uuid  ?? "";
        const itemId    = target.dataset.itemId ?? null;
        const itemName  = target.dataset.name  ?? "";
        const itemImg   = target.dataset.img   ?? "icons/svg/item-bag.svg";
        const basePrice = parseInt(target.dataset.price ?? "0");
        const type      = target.dataset.type  ?? "buy";
        // Where the sold item is deleted from on acceptance: the player's own
        // character ("personal", default) or the Party Actor ("party").
        const itemSource = target.dataset.source ?? "personal";

        const userActor = game.user.character;
        if (!userActor) return ui.notifications.error("You need an assigned character.");

        const partyActorId = game.settings.get(MODULE_ID, "partyActorId");
        const partyActor   = partyActorId ? game.actors.get(partyActorId) : null;
        if (!partyActor) return ui.notifications.error("Party Actor is not configured.");

        // Mirrors the Party Inventory tab's visibility rule — re-check here in case
        // permission was revoked mid-session.
        if (itemSource === "party" && !partyActor.isOwner) {
            return ui.notifications.error("You no longer have permission to sell from the party inventory.");
        }

        // Check the global negotiation lock.
        const existing = partyActor.getFlag(MODULE_ID, NEGOTIATION_FLAG_KEY);
        if (existing && existing.playerId !== game.user.id) {
            return ui.notifications.warn("Another negotiation is already in progress.");
        }

        // Prompt the player for their opening offer — custom layout so the item being
        // negotiated (icon, name, listed price) and the operation (buy/sell) read clearly.
        const currency     = getSystemCurrency();
        const isBuy = type !== "sell";
        // Unpriced items (no catalog entry, no price flag) reach here with basePrice 0 —
        // there is nothing to scale a default offer from, so just seed it at 1.
        const defaultOffer = basePrice > 0
            ? (isBuy ? Math.floor(basePrice * 0.8) : Math.ceil(basePrice * 1.2))
            : 1;
        const listedText = basePrice > 0
            ? `Listed: <i class="fas fa-coins"></i> ${formatPrice(basePrice)}`
            : `Listed: <em>no fixed price</em>`;

        const content = `
            <div class="negotiate-offer-content">
                <div class="negotiate-offer-header">
                    <span class="negotiate-offer-action ${isBuy ? "is-buy" : "is-sell"}">${isBuy ? "Buying" : "Selling"}</span>
                    <div class="negotiate-offer-item">
                        <img src="${itemImg}" class="negotiate-offer-icon"
                             title="Click to view item" width="40" height="40">
                        <span class="negotiate-offer-name">${escapeHTML(itemName)}</span>
                    </div>
                    <span class="negotiate-offer-listed">${listedText}</span>
                </div>
                <div class="negotiate-offer-input-group">
                    <label>Your Offer (${currency})</label>
                    <div class="negotiate-offer-input-wrapper">
                        <i class="fas fa-coins"></i>
                        <input type="number" name="playerOffer" value="${defaultOffer}" min="1" placeholder="${basePrice > 0 ? basePrice : ""}">
                    </div>
                </div>
            </div>
        `;

        const answer = await DialogV2.wait({
            window: { title: "Negotiate Price", icon: "fas fa-handshake" },
            content,
            classes: ["dhs-dialog", "negotiate-offer-dialog"],
            position: { width: 360 },
            // Not modal: modal dialogs render in a top layer Foundry keeps above every
            // other window, so the item sheet opened from the icon below would always be
            // stuck behind it regardless of z-index.
            modal: false,
            render: (ev, dialog) => {
                dialog.element.querySelector(".negotiate-offer-icon").addEventListener("click", async () => {
                    // For a sale, the item being sold and not the store's copy: see viewUuid.
                    const seller = itemSource === "party" ? partyActor : userActor;
                    const doc = isBuy ? await fromUuid(itemUuid) : seller.items.get(itemId);
                    doc?.sheet?.render(true);
                });
            },
            buttons: [
                { action: "confirm", label: "Send Offer", icon: "fas fa-paper-plane", callback: readDialogForm },
                CANCEL_BUTTON
            ]
        });

        if (!answer) return;
        const playerOffer = parseInt(answer.playerOffer);
        if (isNaN(playerOffer) || playerOffer <= 0) return ui.notifications.warn("Invalid offer amount.");

        // Route the write through the GM via query.
        const category = STANDARD_CATEGORIES.find(({ id }) => id === this.activeTab)?.key ?? CUSTOM_TAB;
        const queryResult = await queryStartNegotiation(isBuy
            ? { type, itemUuid, category, playerOffer }
            : { type, itemId, itemSource, playerOffer });

        if (!queryResult.ok) return ui.notifications.error(describeFailure(queryResult.reason));

        // Post the "negotiation started" chat announcement.
        const borderColor = this._getBorderColor("buy");
        const body = `
            <p><strong>${escapeHTML(game.user.name)}</strong> is negotiating for
            <strong>${escapeHTML(itemName)}</strong>.</p>
            <p style="color:var(--color-text-secondary);font-size:0.9em;">
                Listed: ${formatPrice(basePrice)} &mdash; Offer: ${formatPrice(playerOffer)}
            </p>`;
        const chatData = {
            content: buildChatCard({ title: "Negotiation Started", borderColor, body }),
            speaker: ChatMessage.getSpeaker({ actor: userActor })
        };
        const whisperTo = getChatWhisperRecipients();
        if (whisperTo) chatData.whisper = whisperTo;
        foundry.documents.ChatMessage.create(chatData);
    }

    /**
     * Force-cancels the active negotiation. GM-only; available via the store header button.
     * Called from `data-action="cancelNegotiation"`.
     * @param {PointerEvent} event
     * @param {HTMLElement}  target
     */
    async _onCancelNegotiation(event, target) {
        if (!game.user.isGM) return;

        const confirmed = await showStoreDialog({
            title:      "Cancel Negotiation",
            icon:       "fas fa-times-circle",
            headerText: "Force Cancel",
            headerColor: "#D32F2F",
            message:    "Force-cancel the active negotiation? The player's window will close."
        });
        if (!confirmed) return;

        const result = await queryActOnNegotiation({ action: "cancel" });
        if (!result.ok) ui.notifications.error(describeFailure(result.reason));
    }

    async _onTransferFunds(event, target) {
        const userActor = game.user.character;
        if (!userActor) return ui.notifications.error("You need an assigned character.");

        const partyActorId = game.settings.get(MODULE_ID, "partyActorId");
        const partyActor = game.actors.get(partyActorId);
        if (!partyActor) return ui.notifications.error("Party actor not configured.");

        const currency = getSystemCurrency();
        const userWealth = getActorWealth(userActor);
        const partyWealth = getActorWealth(partyActor);

        const content = `
            <div class="store-dialog-content">
                <h3 class="store-dialog-header" style="color: var(--dhs-purple);">Transfer Funds</h3>
            </div>
            <div class="transfer-wealth-display">
                <div class="transfer-wealth-item">
                    <div class="transfer-wealth-label"><i class="fas fa-coins"></i> My Wealth</div>
                    <div class="transfer-wealth-value">${formatPrice(userWealth)}</div>
                </div>
                <div class="transfer-wealth-item">
                    <div class="transfer-wealth-label"><i class="fas fa-users"></i> Party Resources</div>
                    <div class="transfer-wealth-value">${formatPrice(partyWealth)}</div>
                </div>
            </div>
            <div class="transfer-direction-container">
                <button type="button" class="direction-btn deposit-btn selected" data-direction="deposit">
                    <i class="fas fa-arrow-right"></i> Deposit to Party
                </button>
                <button type="button" class="direction-btn withdraw-btn" data-direction="withdraw">
                    <i class="fas fa-arrow-left"></i> Withdraw from Party
                </button>
            </div>
            <input type="hidden" name="direction" value="deposit">
            <div class="store-dialog-input-group">
                <label>Amount (${currency}):</label>
                <input type="number" name="amount" min="1" step="1" placeholder="0">
            </div>
        `;

        const answer = await DialogV2.wait({
            window: { title: "Transfer Funds", icon: "fas fa-exchange-alt" },
            content,
            classes: ["dhs-dialog"],
            modal: true,
            render: (ev, dialog) => {
                const buttons = dialog.element.querySelectorAll(".direction-btn");
                for (const button of buttons) button.addEventListener("click", () => {
                    for (const other of buttons) other.classList.toggle("selected", other === button);
                    dialog.element.querySelector('input[name="direction"]').value = button.dataset.direction;
                });
            },
            buttons: [
                { action: "confirm", label: "Transfer", icon: "fas fa-check", callback: readDialogForm },
                CANCEL_BUTTON
            ]
        });
        if (!answer) return;

        const { direction } = answer;
        const amount = parseInt(answer.amount) || 0;
        if (amount <= 0) return ui.notifications.warn("Invalid amount.");

        if (direction === "deposit") {
            if (amount > getActorWealth(userActor)) return ui.notifications.warn("Insufficient funds.");
            // Deduct from own actor first (player has Owner on their own actor)
            await deductGold(userActor, amount);
            // Deposit to Party Actor via GM query
            const depositResult = await queryDepositToParty(amount);
            if (!depositResult.ok) {
                // Rollback: refund the player
                await addGold(userActor, amount);
                return ui.notifications.error("Failed to deposit funds. Your gold has been refunded.");
            }
        } else {
            // Balance check happens server-side in the GM handler against live data
            const withdrawResult = await queryWithdrawFromParty(amount);
            if (!withdrawResult.ok) {
                if (withdrawResult.reason === "insufficient_funds") return ui.notifications.warn("Insufficient party funds.");
                return ui.notifications.error("Failed to withdraw funds. Please try again.");
            }
            await addGold(userActor, amount);
        }
        this._createTransferChatMessage(userActor, partyActor, amount, direction);
        this.render();
    }

    async _createTransferChatMessage(userActor, partyActor, amount, type) {
        const title = type === "deposit" ? "Funds Deposited" : "Funds Withdrawn";
        const message = type === "deposit"
            ? `<strong>${escapeHTML(userActor.name)}</strong> deposited funds to <strong>${escapeHTML(partyActor.name)}</strong>.`
            : `<strong>${escapeHTML(userActor.name)}</strong> withdrew funds from <strong>${escapeHTML(partyActor.name)}</strong>.`;
        const borderColor = this._getBorderColor("transfer");

        const body = `
            <span style="color: #ffffff; font-size: 1.1em; font-family: 'Lato', sans-serif;">
                ${message}
            </span>
            <span style="color: #d4af37; font-size: 1.3em; font-weight: bold; margin-top: 10px;">
                ${formatPrice(amount)}
            </span>`;

        const chatData = {
            content: buildChatCard({ title, borderColor, body }),
            speaker: ChatMessage.getSpeaker({ actor: userActor })
        };
        const whisperTo = getChatWhisperRecipients();
        if (whisperTo) chatData.whisper = whisperTo;
        await foundry.documents.ChatMessage.create(chatData);

        if (game.audio) foundry.audio.AudioHelper.play({ src: "modules/daggerheart-store/assets/audio/coins.mp3", volume: 0.8, loop: false }, false);
    }

    async _handleSplitPurchase(itemUuid, itemName, price, userActor, partyActor) {
        const userGold = getActorWealth(userActor);
        const partyGold = getActorWealth(partyActor);

        let defaultPartyPay = Math.min(partyGold, price);
        let defaultUserPay = price - defaultPartyPay;
        if (defaultUserPay > userGold) return ui.notifications.warn("Combined funds are insufficient.");

        const content = `
            <div class="split-payment-content">
                <div class="split-payment-header">
                    <span class="split-payment-action">Buying</span>
                    <span class="split-payment-item">${escapeHTML(itemName)}</span>
                    <span class="split-payment-cost">Cost: <i class="fas fa-coins"></i> ${formatPrice(price)}</span>
                </div>
                <div class="split-payment-separator"></div>
                <div class="split-payment-source-group">
                    <div class="split-payment-row">
                        <div class="split-payment-label-group">
                            <span class="split-payment-label">${escapeHTML(userActor.name)}</span>
                            <span class="split-payment-wealth">(${formatPrice(userGold)})</span>
                        </div>
                        <div class="split-payment-input-wrapper">
                            <i class="fas fa-coins"></i>
                            <input type="number" id="user-share" name="user-share" value="${defaultUserPay}" min="0" max="${userGold}">
                        </div>
                    </div>
                </div>
                <div class="split-payment-source-group party">
                    <div class="split-payment-row">
                        <div class="split-payment-label-group">
                            <span class="split-payment-label">Party</span>
                            <span class="split-payment-wealth">(${formatPrice(partyGold)})</span>
                        </div>
                        <div class="split-payment-input-wrapper">
                            <i class="fas fa-coins"></i>
                            <input type="number" id="party-share" name="party-share" value="${defaultPartyPay}" min="0" max="${partyGold}">
                        </div>
                    </div>
                </div>
            </div>
        `;

        const answer = await DialogV2.wait({
            window: { title: "Split Payment", icon: "fas fa-coins" },
            content,
            classes: ["dhs-dialog", "split-payment-dialog"],
            modal: true,
            render: (ev, dialog) => {
                const userIn = dialog.element.querySelector("#user-share");
                const partyIn = dialog.element.querySelector("#party-share");
                userIn.addEventListener("input", () => {
                    let val = parseInt(userIn.value) || 0;
                    if (val > userGold) val = userGold;
                    partyIn.value = Math.max(0, price - val);
                });
                partyIn.addEventListener("input", () => {
                    let val = parseInt(partyIn.value) || 0;
                    if (val > partyGold) val = partyGold;
                    userIn.value = Math.max(0, price - val);
                });
            },
            buttons: [
                { action: "confirm", label: "Purchase", icon: "fas fa-check", callback: readDialogForm },
                CANCEL_BUTTON
            ]
        });
        if (!answer) return;

        const userPay = parseInt(answer["user-share"]) || 0;
        const partyPay = parseInt(answer["party-share"]) || 0;
        if (userPay < 0 || partyPay < 0 || userPay + partyPay !== price) return ui.notifications.error(`The two payments must add up to ${price}, and neither can be negative. Purchase cancelled.`);
        if (userPay > userGold || partyPay > partyGold) return ui.notifications.error("Cannot pay more than available funds. Purchase cancelled.");
        await this._executePurchase({
            itemUuid, itemName, price,
            recipient: userActor,
            payers: [
                { actor: userActor, amount: userPay },
                { actor: partyActor, amount: partyPay }
            ]
        });
    }

    async _executePurchase({ itemUuid, itemName, price, recipient, payers }) {
        const result = await buyItem({ itemUuid, recipient, payers });
        if (!result.ok) {
            ui.notifications.error(describeFailure(result.reason));
            this.render();
            return;
        }

        const partyActor = getPartyActor();
        const charged = payers.filter(p => p.amount > 0);
        const usedPartyFunds = charged.some(p => p.actor === partyActor);
        const payerText = charged.map(({ actor, amount }) => {
            const name = actor === partyActor ? "Party Funds" : actor.name;
            return `<strong>${escapeHTML(name)}</strong> (${formatPrice(amount, { label: false })})`;
        }).join(" & ");
        // Document#link would put the raw name into the card, and the real one of an unidentified item.
        const itemLink = `@UUID[${itemUuid}]{${escapeHTML(getUnidentifiedDisplayData(result.source).name)}}`;
        const borderColor = this._getBorderColor(usedPartyFunds ? "party" : "buy");

        const body = `
            <span style="color: #ffffff !important; font-size: 1.1em; font-weight: bold; font-family: 'Lato', sans-serif; line-height: 1.4;">
                <strong>${escapeHTML(recipient.name)}</strong> purchased ${itemLink}
            </span>
            <span style="color: #bbb; font-size: 0.9em; margin-top: 5px;">
                Paid by: ${payerText}
            </span>
            <span style="color: #d4af37; font-size: 1.2em; font-weight: bold; margin-top: 5px;">
                -${formatPrice(price)}
            </span>`;

        const chatData = {
            content: buildChatCard({ title: "Store Purchase", borderColor, body }),
            speaker: ChatMessage.getSpeaker({ actor: recipient })
        };
        if (!usedPartyFunds) {
            const whisperTo = getChatWhisperRecipients();
            if (whisperTo) chatData.whisper = whisperTo;
        }
        foundry.documents.ChatMessage.create(chatData);

        if (game.audio) {
            const epicItems = game.settings.get(MODULE_ID, "epicItems") || {};
            const soundSrc = epicItems[itemName]
                ? "modules/daggerheart-store/assets/audio/epic.mp3"
                : "modules/daggerheart-store/assets/audio/coins.mp3";
            foundry.audio.AudioHelper.play({ src: soundSrc, volume: 0.8, loop: false }, false);
        }
        this.render();
    }

    // --- GM Actions ---

    async _onOpenConfig(event, target) { new StoreConfig().render(true); }
    async _onOpenRandomizer(event, target) { new StoreRandomizer().render(true); }
    async _onShowToAll(event, target) { globalThis.Store.Show(); }

    async _onShowToPlayer(event, target) {
        const players = game.users.filter(u => !u.isGM && u.active);
        if (players.length === 0) return ui.notifications.warn("No active players.");
        const options = players.map(p => `<option value="${escapeHTML(p.name)}">${escapeHTML(p.name)}</option>`).join("");
        const selectHtml = `<div class="store-dialog-input-group"><label>Select Player:</label><select name="targetPlayer" style="width:100%">${options}</select></div>`;

        const result = await showStoreDialog({
            title: "Show Store to Player", icon: "fas fa-share",
            headerText: "Share Store", headerColor: "#D4AF37",
            message: "Select which player should receive the store window.",
            customContent: selectHtml,
            confirm: { label: "Show", icon: "fas fa-share" }
        });
        if (result) await globalThis.Store.Show({ username: result.targetPlayer });
    }

    async _onSavePreset(event, target) {
        const profiles = foundry.utils.deepClone(game.settings.get(MODULE_ID, "storeProfiles")) || {};
        const currentProfile = game.settings.get(MODULE_ID, "currentProfile") || "Default";
        const existingNames = Object.keys(profiles).filter(n => n !== "Default");
        const defaultSelection = (currentProfile !== "Default" && existingNames.includes(currentProfile)) ? currentProfile : "__new__";

        let selectOptions = `<option value="__new__" ${defaultSelection === "__new__" ? "selected" : ""}>Add a New Profile</option>`;
        for (const name of existingNames) selectOptions += `<option value="${escapeHTML(name)}" ${defaultSelection === name ? "selected" : ""}>${escapeHTML(name)}</option>`;

        const isNewDefault = defaultSelection === "__new__";
        const contentHtml = `
            <div class="store-dialog-content">
                <h3 class="store-dialog-header" style="color: #D4AF37;">Save Profile</h3>
                <p class="store-dialog-description">This will save all current store settings (prices, sales, hidden items, configuration).</p>
            </div>
            <div class="store-dialog-input-group save-profile-select-row">
                <label>Profile:</label>
                <select name="profileSelect" class="save-profile-select">${selectOptions}</select>
            </div>
            <div class="store-dialog-input-group">
                <label class="save-profile-name-label">${isNewDefault ? "Choose the New Profile Name:" : "Update the Name of the Current Profile:"}</label>
                <input type="text" name="profileName" class="save-profile-name-input" maxlength="22" value="${isNewDefault ? "" : escapeHTML(defaultSelection)}" placeholder="Enter profile name">
            </div>
            <div class="save-profile-overwrite-warning" style="display: ${isNewDefault ? "none" : "flex"};">
                <i class="fas fa-exclamation-triangle"></i>
                <span>The selected profile will be overwritten with the current store settings.</span>
            </div>`;

        const answer = await DialogV2.wait({
            window: { title: "Save Store Profile", icon: "fas fa-save" },
            content: contentHtml,
            classes: ["dhs-dialog"],
            modal: true,
            render: (ev, dialog) => {
                const select = dialog.element.querySelector(".save-profile-select");
                const nameInput = dialog.element.querySelector(".save-profile-name-input");
                const nameLabel = dialog.element.querySelector(".save-profile-name-label");
                const warning = dialog.element.querySelector(".save-profile-overwrite-warning");
                const confirmLabel = dialog.element.querySelector('button[data-action="confirm"] span');

                select.addEventListener("change", () => {
                    const isNew = select.value === "__new__";
                    nameLabel.textContent = isNew ? "Choose the New Profile Name:" : "Update the Name of the Current Profile:";
                    warning.style.display = isNew ? "none" : "flex";
                    confirmLabel.textContent = isNew ? "Create New" : "Overwrite Profile";
                    if (isNew) { nameInput.value = ""; nameInput.placeholder = "Enter profile name"; }
                    else { nameInput.value = select.value; nameInput.placeholder = "Rename or keep current name"; }
                });
            },
            buttons: [
                { action: "confirm", label: isNewDefault ? "Create New" : "Overwrite Profile", icon: "fas fa-save", callback: readDialogForm },
                CANCEL_BUTTON
            ]
        });

        if (!answer) return;

        const selectedProfile = answer.profileSelect;
        const inputName = answer.profileName?.trim();
        const isNew = selectedProfile === "__new__";

        let name;
        if (isNew) {
            name = inputName;
            if (!name) return ui.notifications.error("Please enter a name for the new profile.");
        } else {
            name = inputName || selectedProfile;
            if (name !== selectedProfile && profiles[selectedProfile]) delete profiles[selectedProfile];
        }
        if (name === "Default") return ui.notifications.error("You cannot overwrite the factory 'Default' profile. Please choose another name.");

        profiles[name] = Object.fromEntries(PROFILE_SETTINGS.map(key => [key, game.settings.get(MODULE_ID, key)]));
        await game.settings.set(MODULE_ID, "storeProfiles", profiles);
        await game.settings.set(MODULE_ID, "currentProfile", name);
        this.render();
    }

    /**
     * Handles the "Load Profile" button click in the Config UI.
     * Reads the selected profile name from the DOM, shows a confirmation dialog,
     * then delegates the actual settings write to applyProfileByName.
     * Called from _onRender via DEFAULT_OPTIONS.actions (loadPreset).
     * @param {PointerEvent} event - The originating click event.
     * @param {HTMLElement} target - The button element that was clicked.
     * @returns {Promise<void>}
     */
    async _onLoadPreset(event, target) {
        const selectEl = this.element.querySelector(".preset-select");
        if (!selectEl) return;
        const profileName = selectEl.value;

        const confirm = await showStoreDialog({
            title: "Load Profile", icon: "fas fa-folder-open",
            headerText: "Load Profile", headerColor: "#D4AF37",
            message: `Are you sure you want to load the profile <b>"${escapeHTML(profileName)}"</b>?`,
            description: "This will overwrite current store settings."
        });
        if (!confirm) return;

        await this.applyProfileByName(profileName);
        // UI path: store is open, re-render to reflect the newly loaded profile.
        this.render();
    }

    /**
     * Applies a named profile's settings to the world without any UI confirmation.
     * Shared by _onLoadPreset (interactive UI) and Store.Show() (programmatic API).
     * Returns early with an error notification if the profile name is not found.
     * Does not call this.render() — callers are responsible for triggering re-renders.
     * @param {string} profileName - The profile name to load, or "Default" for factory defaults.
     * @returns {Promise<void>}
     */
    async applyProfileByName(profileName) {
        const profile = profileName === "Default"
            ? Object.fromEntries(PROFILE_SETTINGS.map(key => [key, game.settings.settings.get(`${MODULE_ID}.${key}`).default]))
            : game.settings.get(MODULE_ID, "storeProfiles")[profileName];
        if (!profile) {
            ui.notifications.error(`Profile "${profileName}" not found.`);
            return;
        }

        // A profile saved by an older version may lack some settings: those keep their current value.
        for (const key of PROFILE_SETTINGS) {
            if (key in profile) await game.settings.set(MODULE_ID, key, profile[key]);
        }
        await game.settings.set(MODULE_ID, "currentProfile", profileName);

        // Initialize stock bucket for the newly loaded profile if absent
        if (game.user.isGM) {
            await StockManager.initializeStockData();
        }
    }

    async _onDeletePreset(event, target) {
        const selectEl = this.element.querySelector(".preset-select");
        if (!selectEl) return;
        const profileName = selectEl.value;
        if (profileName === "Default") return ui.notifications.warn("You cannot delete the Default profile.");

        const confirm = await showStoreDialog({
            title: "Delete Profile", icon: "fas fa-trash",
            headerText: "Delete Profile", headerColor: "#D32F2F",
            message: `Are you sure you want to delete the profile <b>"${escapeHTML(profileName)}"</b>?`,
            description: "This action cannot be undone."
        });
        if (!confirm) return;

        const profiles = foundry.utils.deepClone(game.settings.get(MODULE_ID, "storeProfiles"));
        if (profiles[profileName]) {
            delete profiles[profileName];
            await game.settings.set(MODULE_ID, "storeProfiles", profiles);
            await game.settings.set(MODULE_ID, "currentProfile", "Default");
            this.render();
        }
    }

    // --- Per-Item Toggle Actions ---

    async _onPriceOverrideChange(event) {
        event.preventDefault(); const input = event.currentTarget; const itemName = input.dataset.name; const newPrice = parseInt(input.value);
        const overrides = foundry.utils.deepClone(game.settings.get(MODULE_ID, "priceOverrides"));
        if (isNaN(newPrice) || newPrice < 0) { delete overrides[itemName]; } else { overrides[itemName] = newPrice; }
        await game.settings.set(MODULE_ID, "priceOverrides", overrides);
    }
    async _onResetPrice(event, target) {
        const itemName = target.dataset.name; const overrides = foundry.utils.deepClone(game.settings.get(MODULE_ID, "priceOverrides"));
        if (overrides.hasOwnProperty(itemName)) { delete overrides[itemName]; await game.settings.set(MODULE_ID, "priceOverrides", overrides); }
    }
    async _onToggleSale(event, target) {
        const itemName = target.dataset.name; const saleItems = foundry.utils.deepClone(game.settings.get(MODULE_ID, "saleItems"));
        if (saleItems[itemName]) { delete saleItems[itemName]; } else { saleItems[itemName] = true; }
        await game.settings.set(MODULE_ID, "saleItems", saleItems); this.render();
    }
    async _onToggleHidden(event, target) {
        const itemName = target.dataset.name; const hiddenItems = foundry.utils.deepClone(game.settings.get(MODULE_ID, "hiddenItems"));
        if (hiddenItems[itemName]) { delete hiddenItems[itemName]; } else { hiddenItems[itemName] = true; }
        await game.settings.set(MODULE_ID, "hiddenItems", hiddenItems); this.render();
    }
    async _onToggleBlockSale(event, target) {
        const itemName = target.dataset.name; const blockedSaleItems = foundry.utils.deepClone(game.settings.get(MODULE_ID, "blockedSaleItems"));
        if (blockedSaleItems[itemName]) { delete blockedSaleItems[itemName]; } else { blockedSaleItems[itemName] = true; }
        await game.settings.set(MODULE_ID, "blockedSaleItems", blockedSaleItems); this.render();
    }
    async _onToggleBlockPurchase(event, target) {
        const itemName = target.dataset.name; const blockedPurchaseItems = foundry.utils.deepClone(game.settings.get(MODULE_ID, "blockedPurchaseItems"));
        if (blockedPurchaseItems[itemName]) { delete blockedPurchaseItems[itemName]; } else { blockedPurchaseItems[itemName] = true; }
        await game.settings.set(MODULE_ID, "blockedPurchaseItems", blockedPurchaseItems); this.render();
    }
    async _onToggleLock(event, target) {
        const itemName = target.dataset.name; const lockedItems = foundry.utils.deepClone(game.settings.get(MODULE_ID, "lockedItems"));
        if (lockedItems[itemName]) { delete lockedItems[itemName]; } else { lockedItems[itemName] = true; }
        await game.settings.set(MODULE_ID, "lockedItems", lockedItems); this.render();
    }
    async _onToggleEpic(event, target) {
        const itemName = target.dataset.name; const epicItems = foundry.utils.deepClone(game.settings.get(MODULE_ID, "epicItems"));
        if (epicItems[itemName]) { delete epicItems[itemName]; } else { epicItems[itemName] = true; }
        await game.settings.set(MODULE_ID, "epicItems", epicItems); this.render();
    }

    // --- Bulk Actions ---

    async _getCurrentTabItemNames() {
        const itemNames = [];
        const rows = this.element.querySelectorAll(`.tab[data-tab="${this.activeTab}"] .store-row`);
        rows.forEach(row => { const btn = row.querySelector("[data-name]"); if (btn) itemNames.push(btn.dataset.name); });
        return itemNames;
    }

    async _onMarkAllOnSale(event, target) {
        const itemNames = await this._getCurrentTabItemNames(); const saleItems = foundry.utils.deepClone(game.settings.get(MODULE_ID, "saleItems"));
        itemNames.forEach(name => saleItems[name] = true); await game.settings.set(MODULE_ID, "saleItems", saleItems);
    }
    async _onRemoveAllFromSale(event, target) {
        const itemNames = await this._getCurrentTabItemNames(); const saleItems = foundry.utils.deepClone(game.settings.get(MODULE_ID, "saleItems"));
        itemNames.forEach(name => delete saleItems[name]); await game.settings.set(MODULE_ID, "saleItems", saleItems);
    }
    async _onShowAllItems(event, target) {
        const itemNames = await this._getCurrentTabItemNames(); const hiddenItems = foundry.utils.deepClone(game.settings.get(MODULE_ID, "hiddenItems"));
        itemNames.forEach(name => delete hiddenItems[name]); await game.settings.set(MODULE_ID, "hiddenItems", hiddenItems);
    }
    async _onHideAllItems(event, target) {
        const itemNames = await this._getCurrentTabItemNames(); const hiddenItems = foundry.utils.deepClone(game.settings.get(MODULE_ID, "hiddenItems"));
        itemNames.forEach(name => hiddenItems[name] = true); await game.settings.set(MODULE_ID, "hiddenItems", hiddenItems);
    }
    async _onMakeAllPurchasable(event, target) {
        const itemNames = await this._getCurrentTabItemNames(); const blockedPurchaseItems = foundry.utils.deepClone(game.settings.get(MODULE_ID, "blockedPurchaseItems"));
        itemNames.forEach(name => delete blockedPurchaseItems[name]); await game.settings.set(MODULE_ID, "blockedPurchaseItems", blockedPurchaseItems);
    }
    async _onDisableAllPurchase(event, target) {
        const itemNames = await this._getCurrentTabItemNames(); const blockedPurchaseItems = foundry.utils.deepClone(game.settings.get(MODULE_ID, "blockedPurchaseItems"));
        itemNames.forEach(name => blockedPurchaseItems[name] = true); await game.settings.set(MODULE_ID, "blockedPurchaseItems", blockedPurchaseItems);
    }
    async _onMakeAllSellable(event, target) {
        const itemNames = await this._getCurrentTabItemNames(); const blockedSaleItems = foundry.utils.deepClone(game.settings.get(MODULE_ID, "blockedSaleItems"));
        itemNames.forEach(name => delete blockedSaleItems[name]); await game.settings.set(MODULE_ID, "blockedSaleItems", blockedSaleItems);
    }
    async _onDisableAllSale(event, target) {
        const itemNames = await this._getCurrentTabItemNames(); const blockedSaleItems = foundry.utils.deepClone(game.settings.get(MODULE_ID, "blockedSaleItems"));
        itemNames.forEach(name => blockedSaleItems[name] = true); await game.settings.set(MODULE_ID, "blockedSaleItems", blockedSaleItems);
    }
    async _onLockAllItems(event, target) {
        const itemNames = await this._getCurrentTabItemNames(); const lockedItems = foundry.utils.deepClone(game.settings.get(MODULE_ID, "lockedItems"));
        itemNames.forEach(name => lockedItems[name] = true); await game.settings.set(MODULE_ID, "lockedItems", lockedItems);
    }
    async _onUnlockAllItems(event, target) {
        const itemNames = await this._getCurrentTabItemNames(); const lockedItems = foundry.utils.deepClone(game.settings.get(MODULE_ID, "lockedItems"));
        itemNames.forEach(name => delete lockedItems[name]); await game.settings.set(MODULE_ID, "lockedItems", lockedItems);
    }

    /**
     * Resets all price overrides across every tab, reverting items to their base prices.
     * Triggered by the "Reset All Prices" bulk-action button via AppV2 data-action binding.
     * @param {PointerEvent} event - The originating click event
     * @param {HTMLElement} target - The button element that was clicked
     * @returns {Promise<void>}
     */
    async _onResetAllPrices(event, target) {
        try {
            await game.settings.set(MODULE_ID, "priceOverrides", {});
        } catch (err) {
            console.error(`${MODULE_ID} | Failed to reset all prices`, err);
            ui.notifications.error("Failed to reset all prices.");
        }
    }
}
