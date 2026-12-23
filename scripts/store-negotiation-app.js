/*!
 * Daggerheart: Store
 * 2025 https://github.com/brunocalado
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License version 3.
 */

import { MODULE_ID, NEGOTIATION_FLAG_KEY } from "./store-constants.js";
import { getPartyActor } from "./store-utils.js";
import { queryActOnNegotiation } from "./socket.js";
import { describeFailure } from "./transactions.js";

const { ApplicationV2, HandlebarsApplicationMixin, DialogV2 } = foundry.applications.api;

/**
 * What the GM's and the player's negotiation windows have in common. Neither listens for changes:
 * `showNegotiation` in module.js opens, redraws and closes them as the flag on the Party Actor
 * changes.
 */
export class NegotiationApp extends HandlebarsApplicationMixin(ApplicationV2) {
    /** The negotiation in progress, if any. */
    get _negotiation() {
        return getPartyActor()?.getFlag(MODULE_ID, NEGOTIATION_FLAG_KEY);
    }

    /**
     * Closing by hand cancels the negotiation, so it asks first. This cannot live in _preClose:
     * Foundry ignores what that returns, and the window would close on "No" as well.
     * @param {object} [options]
     */
    async close(options = {}) {
        if (!options.force && this._negotiation) {
            const confirmed = await DialogV2.confirm({
                window:  { title: "Cancel Negotiation" },
                content: "<p>Close and cancel the active negotiation?</p>"
            });
            if (!confirmed) return this;
            // When the cancel is refused, as with no GM connected, the window still closes.
            await this._act({ action: "cancel" });
        }
        return super.close(options);
    }

    /**
     * Makes a move in the negotiation and tells the user when it was refused.
     * @param {{action: string, amount?: number}} move
     */
    async _act(move) {
        const result = await queryActOnNegotiation(move);
        if (!result.ok) ui.notifications.warn(describeFailure(result.reason));
    }
}
