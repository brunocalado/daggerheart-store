/*!
 * Daggerheart: Store
 * 2025 https://github.com/brunocalado
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License version 3.
 */

/**
 * Player-side negotiation window for the Daggerheart Store.
 * Opens when the player starts a negotiation. Closing it cancels the negotiation.
 */

import { NEGOTIATION_STAGES } from "./store-constants.js";
import { getSystemCurrency } from "./store-utils.js";
import { NegotiationApp } from "./store-negotiation-app.js";

export class PlayerNegotiationApp extends NegotiationApp {
    static DEFAULT_OPTIONS = {
        id: "daggerheart-store-negotiation-player",
        window: {
            title:     "Negotiate Price",
            icon:      "fas fa-handshake",
            resizable: false,
            controls:  []
        },
        position: { width: 320, height: "auto" },
        classes:  ["daggerheart-store-negotiation-player"],
        actions: {
            acceptCounter: PlayerNegotiationApp.prototype._onAcceptCounter,
            submitFinal:   PlayerNegotiationApp.prototype._onSubmitFinal
        }
    };

    static BASE_APPLICATION = foundry.applications.api.ApplicationV2;

    static PARTS = {
        main: { template: "modules/daggerheart-store/templates/player-negotiation.hbs" }
    };

    // ---------------------------------------------------------------
    // Data
    // ---------------------------------------------------------------

    /**
     * Builds the Handlebars context from the current negotiation flag.
     * Called on every render triggered by flag changes.
     * @param {object} options
     * @returns {Promise<object>}
     */
    async _prepareContext(options) {
        const flag  = this._negotiation ?? {};
        const stage = flag.stage ?? NEGOTIATION_STAGES.PENDING_GM;

        return {
            flag,
            stage,
            itemName:    flag.itemName,
            basePrice:   flag.basePrice,
            type:        flag.type,
            playerOffer: flag.playerOffer ?? null,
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
     * Player accepts the GM's counter-proposal, which settles the deal at that price.
     * Called from `data-action="acceptCounter"` in the template.
     */
    async _onAcceptCounter() {
        await this._act({ action: "accept" });
    }

    /**
     * Player submits their final offer after receiving a GM counter-proposal.
     * Called from `data-action="submitFinal"` in the template.
     */
    async _onSubmitFinal() {
        const amount = parseInt(this.element.querySelector("input[name='finalOffer']").value);
        if (!(amount > 0)) return ui.notifications.warn("Please enter a valid offer amount.");

        const { type, basePrice } = this._negotiation;
        if (type === "sell" && amount < basePrice) {
            return ui.notifications.warn("Sell offer cannot be lower than the base price.");
        }
        await this._act({ action: "final", amount });
    }
}
