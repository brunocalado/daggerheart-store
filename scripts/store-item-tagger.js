/*!
 * Daggerheart: Store
 * 2025 https://github.com/brunocalado
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License version 3.
 */

import { MODULE_ID, STORE_FLAGS } from "./store-constants.js";
import { getValidItemTypes } from "./store-utils.js";

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;
const { ForcedDeletion } = foundry.data.operators;

/** Item types whose tier is stored in system.tier, not in module flags */
const SYSTEM_TIER_TYPES = ["weapon", "armor"];

/**
 * Update data that writes the store tags of one item. For each tag, undefined leaves it alone and
 * null clears it.
 * @param {Item} item
 * @param {object} tags
 * @param {number|null} [tags.price]
 * @param {number|null} [tags.tier]
 * @param {string|null} [tags.header]
 * @returns {object}
 */
function buildTagUpdate(item, { price, tier, header }) {
    const flags = {};
    if (price !== undefined) flags[STORE_FLAGS.price] = price ?? new ForcedDeletion();
    if (header !== undefined) flags[STORE_FLAGS.header] = header ?? new ForcedDeletion();

    const update = { _id: item.id, flags: { [MODULE_ID]: flags } };
    if (SYSTEM_TIER_TYPES.includes(item.type)) {
        // Weapons and armor keep their tier in system.tier, which is never cleared. A tier flag
        // would win over it in getItemTier(), so one left by an old version goes away here.
        if (tier) update["system.tier"] = tier;
        flags[STORE_FLAGS.tier] = new ForcedDeletion();
    } else if (tier !== undefined) {
        flags[STORE_FLAGS.tier] = tier ?? new ForcedDeletion();
    }
    return update;
}

/**
 * Store Item Tagger Application
 * Allows dragging and dropping items or folders to edit their Store tags (Price, Tier, Header).
 * Supports single-item mode (one item dropped) and folder-batch mode (folder dropped).
 */
export class StoreItemTagger extends HandlebarsApplicationMixin(ApplicationV2) {
    constructor(options) {
        super(options);
        this.item = null;
        this.tags = {
            price: null,
            tier: null,
            header: null
        };
        /** @type {Item[]} Items loaded from a folder drop, for batch editing. */
        this.folderItems = [];
    }

    static DEFAULT_OPTIONS = {
        id: "daggerheart-store-tagger",
        tag: "form",
        form: {
            closeOnSubmit: false
        },
        window: {
            title: "Daggerheart Store: Item Tagger",
            icon: "fas fa-tags",
            resizable: true
        },
        position: { width: 400, height: "auto" },
        classes: ["daggerheart-store-tagger"],
        actions: {
            saveTags: StoreItemTagger.prototype._onSaveTags,
            clearItem: StoreItemTagger.prototype._onClearItem,
            clearFolder: StoreItemTagger.prototype._onClearFolder
        }
    };

    static BASE_APPLICATION = foundry.applications.api.ApplicationV2;

    static PARTS = {
        main: {
            template: "modules/daggerheart-store/templates/item-tagger.hbs"
        }
    };

    /**
     * Prepares context data for the Handlebars template.
     * Exposes isSystemTierType so the template can branch tier UI for weapon/armor.
     * In folder-batch mode, exposes folderItems and hasFolderItems instead.
     * @param {object} options - Render options from AppV2 lifecycle
     * @returns {Promise<object>} Template context
     */
    async _prepareContext(options) {
        return {
            item: this.item,
            tags: this.tags,
            hasItem: !!this.item,
            isSystemTierType: this.item ? SYSTEM_TIER_TYPES.includes(this.item.type) : false,
            folderItems: this.folderItems,
            hasFolderItems: this.folderItems.length > 0
        };
    }

    _onRender(context, options) {
        super._onRender(context, options);
        const html = this.element;
        
        const dropZone = html.querySelector(".drop-zone");
        if (dropZone) {
            dropZone.addEventListener("dragover", (e) => {
                e.preventDefault();
                dropZone.classList.add("hover");
            });
            dropZone.addEventListener("dragleave", () => dropZone.classList.remove("hover"));
            dropZone.addEventListener("drop", this._onDrop.bind(this));
        }

        const itemPreview = html.querySelector(".item-preview");
        if (itemPreview) {
            itemPreview.addEventListener("dragover", (e) => {
                e.preventDefault();
                itemPreview.classList.add("drag-over");
            });
            itemPreview.addEventListener("dragleave", () => itemPreview.classList.remove("drag-over"));
            itemPreview.addEventListener("drop", this._onDrop.bind(this));
        }

        // Live Preview Listeners
        const priceInput = html.querySelector("input[name='price']");
        const tierSelect = html.querySelector("select[name='tier']");
        const headerInput = html.querySelector("input[name='header']");

        const updatePreviews = () => {
            const price = priceInput?.value;
            const tier = tierSelect?.value;
            const header = headerInput?.value;

            const pricePreview = html.querySelector(".preview-price");
            if (pricePreview) pricePreview.textContent = price ? `Price: ${price}` : "(not set)";

            const tierPreview = html.querySelector(".preview-tier");
            if (tierPreview) tierPreview.textContent = tier ? `Tier: ${tier}` : "(not set)";

            const headerPreview = html.querySelector(".preview-header");
            if (headerPreview) headerPreview.textContent = header ? `Header: ${header}` : "(not set)";
        };

        if (priceInput) priceInput.addEventListener("input", updatePreviews);
        if (tierSelect) tierSelect.addEventListener("change", updatePreviews);
        if (headerInput) headerInput.addEventListener("input", updatePreviews);

        // View buttons — open each item's sheet for inspection (folder-batch mode only).
        html.querySelectorAll(".view-item-btn").forEach(btn => {
            btn.addEventListener("click", async (e) => {
                e.stopPropagation();
                const item = await fromUuid(btn.dataset.uuid);
                if (item) item.sheet.render(true);
            });
        });

        // Batch mode selects: show/hide the paired input based on mode.
        // The input must appear after the select inside .batch-field-row for the ~ sibling selector to work.
        const priceModeSelect  = html.querySelector("select[name='price-mode']");
        const priceNumberInput = html.querySelector("select[name='price-mode'] ~ input[name='price']");
        const headerModeSelect  = html.querySelector("select[name='header-mode']");
        const headerTextInput   = html.querySelector("select[name='header-mode'] ~ input[name='header']");

        const syncBatchInput = (select, input) => {
            if (!select || !input) return;
            input.style.display = select.value === "set" ? "" : "none";
            select.addEventListener("change", () => {
                input.style.display = select.value === "set" ? "" : "none";
            });
        };

        syncBatchInput(priceModeSelect, priceNumberInput);
        syncBatchInput(headerModeSelect, headerTextInput);
    }

    /**
     * Handles drop events on the drop zone and item preview areas.
     * Dispatches to single-item or folder handlers based on drag data type.
     * Attached in _onRender via dragover/dragleave/drop listeners.
     * @param {DragEvent} event - The native DOM drag event
     */
    async _onDrop(event) {
        event.preventDefault();
        const dropZone = this.element.querySelector(".drop-zone");
        if (dropZone) dropZone.classList.remove("hover");
        const itemPreview = this.element.querySelector(".item-preview");
        if (itemPreview) itemPreview.classList.remove("drag-over");

        const data = foundry.applications.ux.TextEditor.implementation.getDragEventData(event);
        if (!data?.type) return;

        if (data.type === "Item") {
            await this._onDropItem(data);
        } else if (data.type === "Folder") {
            await this._onDropFolder(data);
        }
    }

    /**
     * Handles a single Item drop — loads the item and enters single-item edit mode.
     * @param {{type: string, uuid: string}} data - Normalized drag event data
     */
    async _onDropItem(data) {
        const item = await fromUuid(data.uuid);
        if (!item) return;

        const validTypes = getValidItemTypes();
        if (!validTypes.includes(item.type)) {
            ui.notifications.warn(`Invalid item type. Only ${validTypes.join(", ")} are allowed.`);
            return;
        }

        // Clear folder mode when switching to single-item mode.
        this.folderItems = [];
        this.item = item;

        this._parseTags(item);
        this.render();
    }

    /**
     * Handles a Folder drop — loads immediate children of the types the store sells
     * and enters folder-batch edit mode. Supports both world folders and compendium folders.
     * No recursion: only the direct children of the dropped folder are loaded.
     * @param {{type: string, uuid: string}} data - Normalized drag event data
     */
    async _onDropFolder(data) {
        const folder = await fromUuid(data.uuid);
        if (!folder) return;

        let items;
        if (folder.pack) {
            // Compendium folder: query the pack for items directly in this folder.
            const pack = game.packs.get(folder.pack);
            items = await pack.getDocuments({ folder: folder.id });
        } else {
            // World folder: contents returns immediate children without recursion.
            items = folder.contents.filter(d => d.documentName === "Item");
        }

        const validTypes = getValidItemTypes();
        const validItems = items.filter(i => validTypes.includes(i.type));

        if (!validItems.length) {
            ui.notifications.warn(`No valid store items found in that folder. Allowed types: ${validTypes.join(", ")}.`);
            return;
        }

        // Enter folder-batch mode; clear single-item state.
        this.item = null;
        this.tags = { price: null, tier: null, header: null };
        this.folderItems = validItems;
        this.render();
    }

    /**
     * Reads store metadata from item flags into local tag state.
     * For weapon/armor, tier is read from system.tier instead of a module flag.
     * Called after drop and after save to refresh the UI.
     * @param {Item} item - The item document
     */
    _parseTags(item) {
        this.tags.price  = item.getFlag(MODULE_ID, STORE_FLAGS.price)  ?? null;
        this.tags.header = item.getFlag(MODULE_ID, STORE_FLAGS.header) ?? null;

        if (SYSTEM_TIER_TYPES.includes(item.type)) {
            // For weapon/armor, tier comes from the system data field, never from a flag.
            const raw = item.system?.tier;
            this.tags.tier = (raw !== undefined && raw !== null && raw !== "") ? parseInt(raw) : null;
        } else {
            // Old versions stored the tier as text; the template compares it with numbers.
            this.tags.tier = Number(item.getFlag(MODULE_ID, STORE_FLAGS.tier)) || null;
        }
    }

    /**
     * Writes the form's tags to the loaded item or, in folder-batch mode, to the checked items.
     * In folder-batch mode, Price and Header have a mode select ("keep", "set" or "clear") and Tier
     * uses "" to leave it unchanged and "none" to clear it. In single-item mode the mode selects are
     * absent and an empty field clears the tag.
     * Triggered by the "Save" action button in the tagger form.
     * @param {Event} event - The triggering DOM event
     * @param {HTMLElement} target - The action target element
     */
    async _onSaveTags(event, target) {
        const batch = this.folderItems.length > 0;
        let items = this.item ? [this.item] : [];
        if (batch) {
            // Checkboxes are DOM state — collect checked UUIDs at save time.
            const checkedUuids = new Set(
                [...this.element.querySelectorAll(".folder-item-list input[type=checkbox]:checked")]
                    .map(cb => cb.dataset.uuid)
            );
            items = this.folderItems.filter(i => checkedUuids.has(i.uuid));
            if (!items.length) {
                ui.notifications.warn("No items are checked.");
                return;
            }
        }
        if (!items.length) return;

        const formData = new FormData(event.target.closest("form"));
        const readTag = (mode, value) => {
            if (mode === "keep") return undefined;
            return mode === "clear" ? null : value;
        };
        const rawPrice = formData.get("price");
        const rawTier = formData.get("tier");

        await this._saveTags(items, {
            price: readTag(formData.get("price-mode"), rawPrice ? Math.max(0, Math.floor(Number(rawPrice))) : null),
            tier: Number(rawTier) || (batch && rawTier !== "none" ? undefined : null),
            header: readTag(formData.get("header-mode"), formData.get("header")?.trim() || null)
        });

        ui.notifications.info(batch ? `Updated tags for ${items.length} item(s).` : `Updated tags for ${this.item.name}`);
        if (!batch) this._parseTags(this.item);
        this.render();
    }

    /**
     * Writes tags to one or more items in a single update.
     * @param {Item[]} items - Items of one folder, or one item, so they all share the same pack and parent
     * @param {object} tags - See {@link buildTagUpdate}
     */
    async _saveTags(items, tags) {
        const { pack, parent } = items[0];
        await Item.implementation.updateDocuments(items.map(item => buildTagUpdate(item, tags)), { pack, parent });
    }

    /**
     * Clears single-item mode and returns to the empty drop zone.
     * Also defensively resets folderItems in case both modes were somehow active.
     */
    _onClearItem() {
        this.item = null;
        this.tags = { price: null, tier: null, header: null };
        this.folderItems = [];
        this.render();
    }

    /**
     * Clears folder-batch mode and returns to the empty drop zone.
     */
    _onClearFolder() {
        this.folderItems = [];
        this.render();
    }
}