/*!
 * Daggerheart: Store
 * 2025 https://github.com/brunocalado
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License version 3.
 */

/**
 * Player-side negotiation window for the Daggerheart Store.
 * Opens when a player initiates a price bargain. Reacts to Party Actor flag
 * changes (via the updateActor hook) to reflect GM responses in real time.
 * Closing this window cancels the negotiation.
 */

import { MODULE_ID, NEGOTIATION_FLAG_KEY, NEGOTIATION_STAGES } from "./store-constants.js";
import { getPartyActor, getSystemCurrency } from "./store-utils.js";
import { queryActOnNegotiation } from "./socket.js";
import { describeFailure } from "./transactions.js";

const { ApplicationV2, HandlebarsApplicationMixin, DialogV2 } = foundry.applications.api;

export class PlayerNegotiationApp extends HandlebarsApplicationMixin(ApplicationV2) {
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
    // Constructor
    // ---------------------------------------------------------------

    /**
     * @param {object} options
     * @param {string} options.itemUuid  - Compendium UUID of the item being negotiated
     * @param {string} options.itemName  - Display name of the item
     * @param {number} options.basePrice - The listed price before any negotiation
     * @param {string} options.type      - "buy" or "sell"
     */
    constructor(options = {}) {
        super(options);

        // Bind a named handler so it can be removed on close.
        this._onPartyUpdate = this._handlePartyActorUpdate.bind(this);
        Hooks.on("updateActor", this._onPartyUpdate);
    }

    // ---------------------------------------------------------------
    // Lifecycle
    // ---------------------------------------------------------------

    /**
     * Cleans up the updateActor hook on window close.
     * Called from `_onRender` lifecycle via ApplicationV2.
     * @param {object} options
     */
    _onClose(options) {
        Hooks.off("updateActor", this._onPartyUpdate);
        super._onClose?.(options);
    }

    /**
     * Intercepts manual close to confirm cancellation.
     * Skipped for programmatic closes (options.force = true).
     * @param {object} options
     * @returns {Promise<boolean|void>} false to abort the close
     */
    async _preClose(options) {
        if (options?.force) return;

        const partyActor = getPartyActor();
        const flag       = partyActor?.getFlag(MODULE_ID, NEGOTIATION_FLAG_KEY);
        if (flag?.playerId !== game.user.id) return;

        const confirmed = await DialogV2.confirm({
            window:  { title: "Cancel Negotiation" },
            content: "<p>Close and cancel the active negotiation?</p>"
        });
        if (!confirmed) return false;

        await this._act({ action: "cancel" });
    }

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
        const partyActor = getPartyActor();
        const flag       = partyActor?.getFlag(MODULE_ID, NEGOTIATION_FLAG_KEY) ?? {};
        const stage      = flag.stage ?? NEGOTIATION_STAGES.PENDING_GM;

        return {
            flag,
            stage,
            itemName:    flag.itemName  ?? this.options.itemName,
            basePrice:   flag.basePrice ?? this.options.basePrice,
            type:        flag.type      ?? this.options.type,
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

        const flag = getPartyActor()?.getFlag(MODULE_ID, NEGOTIATION_FLAG_KEY);
        if (flag?.type === "sell" && amount < flag.basePrice) {
            return ui.notifications.warn("Sell offer cannot be lower than the base price.");
        }
        await this._act({ action: "final", amount });
    }

    // ---------------------------------------------------------------
    // Internal helpers
    // ---------------------------------------------------------------

    /**
     * Handles changes to the Party Actor negotiation flag.
     * Registered as an updateActor hook in the constructor; checks whether
     * the changed actor is the party actor and whether the negotiation flag moved.
     * @param {Actor}  actor
     * @param {object} changes
     */
    _handlePartyActorUpdate(actor, changes) {
        const partyActorId = game.settings.get(MODULE_ID, "partyActorId");
        if (actor.id !== partyActorId) return;

        const negChanges = foundry.utils.getProperty(changes, `flags.${MODULE_ID}.${NEGOTIATION_FLAG_KEY}`);
        if (negChanges === undefined) return;

        this._onFlagChanged();
    }

    /** Re-renders on a new stage, and closes the window when the negotiation is over. */
    _onFlagChanged() {
        if (getPartyActor()?.getFlag(MODULE_ID, NEGOTIATION_FLAG_KEY)) this.render();
        else this.close({ force: true });
    }

    /**
     * Makes a move in the negotiation and tells the player when it was refused.
     * @param {{action: string, amount?: number}} move
     */
    async _act(move) {
        const result = await queryActOnNegotiation(move);
        if (!result.ok) ui.notifications.warn(describeFailure(result.reason));
    }
}
