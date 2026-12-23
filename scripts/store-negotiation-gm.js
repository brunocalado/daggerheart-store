/*!
 * Daggerheart: Store
 * 2025 https://github.com/brunocalado
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License version 3.
 */

/**
 * GM-side negotiation window for the Daggerheart Store.
 * Auto-opens when a player starts a negotiation (via the module.js updateActor hook).
 * Reacts to Party Actor flag changes in real time. Closing this window cancels
 * the negotiation.
 */

import { MODULE_ID, NEGOTIATION_FLAG_KEY, NEGOTIATION_STAGES } from "./store-constants.js";
import { getPartyActor, getSystemCurrency } from "./store-utils.js";
import { queryActOnNegotiation } from "./socket.js";
import { describeFailure } from "./transactions.js";

const { ApplicationV2, HandlebarsApplicationMixin, DialogV2 } = foundry.applications.api;

export class GMNegotiationApp extends HandlebarsApplicationMixin(ApplicationV2) {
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
    // Constructor
    // ---------------------------------------------------------------

    constructor(options = {}) {
        super(options);

        this._onPartyUpdate = this._handlePartyActorUpdate.bind(this);
        Hooks.on("updateActor", this._onPartyUpdate);
    }

    // ---------------------------------------------------------------
    // Lifecycle
    // ---------------------------------------------------------------

    /**
     * Cleans up the updateActor hook on window close.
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

        if (!this._getFlag()) return;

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
     * @param {object} options
     * @returns {Promise<object>}
     */
    async _prepareContext(options) {
        const flag  = this._getFlag() ?? {};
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
     * Makes a move in the negotiation and tells the GM when it was refused.
     * @param {{action: string, amount?: number}} move
     */
    async _act(move) {
        const result = await queryActOnNegotiation(move);
        if (!result.ok) ui.notifications.warn(describeFailure(result.reason));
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

    // ---------------------------------------------------------------
    // Internal helpers
    // ---------------------------------------------------------------

    /**
     * Handles changes to the Party Actor negotiation flag.
     * Registered as an updateActor hook in the constructor.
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
        if (this._getFlag()) this.render();
        else this.close({ force: true });
    }

    /**
     * Returns the current negotiation flag from the Party Actor, or null.
     * @returns {object|null}
     */
    _getFlag() {
        return getPartyActor()?.getFlag(MODULE_ID, NEGOTIATION_FLAG_KEY) ?? null;
    }
}
