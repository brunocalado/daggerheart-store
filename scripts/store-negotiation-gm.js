/*!
 * Daggerheart: Store
 * 2025 https://github.com/brunocalado
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License version 3.
 */

/**
 * GM-side negotiation window for the Daggerheart Store.
 * Opens when a player starts a negotiation. Closing it cancels the negotiation.
 */

import { MODULE_ID, NEGOTIATION_STAGES } from "./store-constants.js";
import { getSystemCurrency } from "./store-utils.js";
import { NegotiationApp } from "./store-negotiation-app.js";

export class GMNegotiationApp extends NegotiationApp {
    static DEFAULT_OPTIONS = {
        id: "daggerheart-store-negotiation-gm",
        window: {
            title:     "Negotiation Request",
            icon:      "fas fa-handshake",
            resizable: false,
            controls:  []
        },
        position: { width: 340, height: "auto" },
        classes:  ["daggerheart-store-negotiation-gm"],
        actions: {
            counter:  GMNegotiationApp.prototype._onCounter,
            accept:   GMNegotiationApp.prototype._onAccept,
            reject:   GMNegotiationApp.prototype._onReject,
            viewItem: GMNegotiationApp.prototype._onViewItem
        }
    };

    static BASE_APPLICATION = foundry.applications.api.ApplicationV2;

    static PARTS = {
        main: { template: "modules/daggerheart-store/templates/gm-negotiation.hbs" }
    };

    // ---------------------------------------------------------------
    // Data
    // ---------------------------------------------------------------

    /**
     * Builds the Handlebars context from the current negotiation flag.
     * @param {object} options
     * @returns {Promise<object>}
     */
    async _prepareContext(options) {
        const flag  = this._negotiation ?? {};
        const stage = flag.stage ?? NEGOTIATION_STAGES.PENDING_GM;

        // A failed/slow-to-resolve lookup (e.g. the item's compendium pack hasn't been
        // indexed yet on this client) must never abort the whole render — fall back to a
        // generic icon instead of leaving the window stuck unrendered.
        let itemImg = "icons/svg/item-bag.svg";
        if (flag.itemUuid) {
            try {
                const item = await fromUuid(flag.itemUuid);
                if (item?.img) itemImg = item.img;
            } catch (err) {
                console.warn(`${MODULE_ID} | GMNegotiationApp: could not resolve item image for ${flag.itemUuid}`, err);
            }
        }

        return {
            flag,
            stage,
            playerName:  flag.playerName  ?? "Unknown",
            itemName:    flag.itemName    ?? "",
            itemImg,
            itemUuid:    flag.itemUuid    ?? "",
            basePrice:   flag.basePrice   ?? 0,
            type:        flag.type        ?? "buy",
            itemSource:  flag.itemSource  ?? "personal",
            playerOffer: flag.playerOffer ?? 0,
            gmCounter:   flag.gmCounter   ?? null,
            currency:    getSystemCurrency(),
            isPendingGm:       stage === NEGOTIATION_STAGES.PENDING_GM,
            isPendingPlayer:   stage === NEGOTIATION_STAGES.PENDING_PLAYER,
            isPendingGmFinal:  stage === NEGOTIATION_STAGES.PENDING_GM_FINAL
        };
    }

    // ---------------------------------------------------------------
    // Actions
    // ---------------------------------------------------------------

    /**
     * GM sends a counter-offer. Called from `data-action="counter"` in the template.
     */
    async _onCounter() {
        const amount = parseInt(this.element.querySelector("input[name='counterOffer']").value);
        if (!(amount > 0)) return ui.notifications.warn("Please enter a valid counter-offer amount.");
        await this._act({ action: "counter", amount });
    }

    /**
     * GM accepts the player's current offer, which settles the deal.
     * Called from `data-action="accept"` in the template.
     */
    async _onAccept() {
        await this._act({ action: "accept" });
    }

    /**
     * GM rejects the player's final offer, ending the negotiation.
     * Called from `data-action="reject"` in the template.
     */
    async _onReject() {
        await this._act({ action: "cancel" });
    }

    /**
     * Opens the item's sheet for a quick reference look.
     * Called from `data-action="viewItem"` on the item icon in the template.
     * @param {PointerEvent} event
     * @param {HTMLElement}  target
     */
    async _onViewItem(event, target) {
        const uuid = target.dataset.uuid;
        if (!uuid) return;
        const doc = await fromUuid(uuid);
        if (doc?.sheet) doc.sheet.render(true);
    }
}
