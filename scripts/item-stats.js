/*!
 * Daggerheart: Store
 * 2025 https://github.com/brunocalado
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License version 3.
 */

/**
 * Pure helpers for extracting weapon and armor stats from item documents and
 * formatting them for display. Extracted from `store-app.js` so the main class
 * can focus on lifecycle, rendering, and action handlers.
 *
 * These functions read `doc.system`, `CONFIG.DH`, and `game.i18n` but never
 * `this` — they are safe to import and call from anywhere once Foundry's
 * `init` hook has fired.
 */

import { MODULE_ID } from "./store-constants.js";
import { getItemTier } from "./store-utils.js";
import { cleanDescription, cleanDescriptionString, parseDamageTypes, configLabel } from "./item-display.js";

/**
 * Damage of a weapon as text, e.g. "d8+3 (Physical)". The die count is shown only when the weapon
 * fixes it: for the other multipliers it comes from the wielder, and the system's own item tags
 * leave it out too.
 *
 * @param {Object|null} damage - The attack's `damage.main`, null for a weapon without damage
 * @param {Object} [options]
 * @param {boolean} [options.abbreviated=false] - Short damage types with no space, for the store row
 * @returns {string}
 */
function formatDamage(damage, { abbreviated = false } = {}) {
    if (!damage) return "";
    const { value, type } = damage;
    let text;
    if (value.custom.enabled) {
        text = value.custom.formula;
    } else {
        const count = value.multiplier === "flat" && value.flatMultiplier > 1 ? value.flatMultiplier : "";
        text = `${count}${value.dice}${value.bonus ? value.bonus.signedString() : ""}`;
    }
    const types = parseDamageTypes(type, abbreviated);
    if (!types) return text;
    return abbreviated ? `${text}(${types})` : `${text} (${types})`;
}

/**
 * Average damage of an attack in the hands of an actor, or null when it deals none.
 *
 * Uses the global Roll on purpose: Daggerheart replaces it with a subclass that resolves "@prof"
 * inside "@profd8". foundry.dice.Roll reads "@profd8" as one unknown key and drops the die.
 *
 * @param {Object} attack - The action data (`system.attack`)
 * @param {Actor} actor - The character who would roll it
 * @returns {number|null}
 */
export function getAverageDamage(attack, actor) {
    const formula = attack.damage.main?.value.getFormula();
    if (!formula || !Roll.validate(formula)) return null;
    const rollData = actor.getRollData();
    const total = options => new Roll(formula, rollData).evaluateSync(options).total;
    return (total({ minimize: true }) + total({ maximize: true })) / 2;
}

/**
 * Reads the features of a weapon or armor. `system.weaponFeatures` and `system.armorFeatures` are
 * getters the system marks for deprecation, so callers pass the stored `itemFeatures` directly.
 *
 * @param {Object} itemFeatures - The stored features, keyed by id
 * @param {Object} allFeatures - Built-in and homebrew features (`CONFIG.DH.ITEM.all*Features()`).
 *   Built-in label/description are i18n keys, homebrew ones are plain text and GM-written HTML,
 *   and localize() passes the latter through.
 * @returns {{name: string, description: string}[]}
 */
function readFeatures(itemFeatures, allFeatures) {
    const features = [];
    for (const feature of Object.values(itemFeatures)) {
        const config = allFeatures[feature.value];
        // Unknown id (e.g. a homebrew feature deleted after use): skip rather than show "undefined".
        if (!config?.description) continue;
        const name = game.i18n.localize(config.label ?? feature.value);
        const description = cleanDescriptionString(game.i18n.localize(config.description));
        if (description) features.push({ name, description });
    }
    return features;
}

/**
 * Generates the weapon summary string used in the inventory row.
 * @param {Item} doc - The weapon item document
 * @returns {string}
 */
export function getWeaponSummary(doc) {
    try {
        if (doc.type !== "weapon") return "";
        const system = doc.system;
        if (!system.attack) return "";

        const weaponTrait = configLabel(CONFIG.DH.ACTIONS.rollTypeTraits, system.attack.roll?.trait, "short");
        const weaponRange = configLabel(CONFIG.DH.GENERAL.range, system.attack.range);

        const damageSection = formatDamage(system.attack.damage.main, { abbreviated: true });
        const weaponBurden = configLabel(CONFIG.DH.GENERAL.burden, system.burden);

        const parts = [weaponTrait, weaponRange, damageSection, weaponBurden];
        return parts.filter(p => p && String(p).trim() !== "").join(" - ");
    } catch (err) {
        console.error(`${MODULE_ID} | Error generating weapon summary for ${doc.name}:`, err);
        return "";
    }
}

/**
 * Generates the armor summary string used in the inventory row.
 * @param {Item} doc - The armor item document
 * @returns {string}
 */
export function getArmorSummary(doc) {
    try {
        if (doc.type !== "armor") return "";
        const system = doc.system;
        const baseScore = system.armor?.max ?? 0;
        const baseThresholdsMajor = system.baseThresholds?.major ?? 0;
        const baseThresholdsSevere = system.baseThresholds?.severe ?? 0;
        return `Score: ${baseScore} - Thresholds: ${baseThresholdsMajor}/${baseThresholdsSevere}`;
    } catch (err) {
        console.error(`${MODULE_ID} | Error generating armor summary for ${doc.name}:`, err);
        return "";
    }
}

/**
 * Extracts weapon stats from a document.
 * @param {Item} doc - The weapon item document
 * @returns {Object}
 */
export function extractWeaponStats(doc) {
    try {
        const system = doc.system;
        if (!system.attack) return {};

        const trait = configLabel(CONFIG.DH.ACTIONS.rollTypeTraits, system.attack.roll?.trait);
        // The id travels with the label: the comparison orders ranges by id, since the label
        // follows the client language.
        const rangeId = system.attack.range;
        const range = configLabel(CONFIG.DH.GENERAL.range, rangeId);

        return {
            trait, range, rangeId,
            damageDisplay: formatDamage(system.attack.damage.main),
            isDirect: system.attack.damage.main?.direct === true,
            burden: configLabel(CONFIG.DH.GENERAL.burden, system.burden),
            features: readFeatures(system.itemFeatures, CONFIG.DH.ITEM.allWeaponFeatures())
        };
    } catch (err) {
        console.error(`${MODULE_ID} | Error extracting weapon stats:`, err);
        return {};
    }
}

/**
 * Extracts armor stats from a document.
 * @param {Item} doc - The armor item document
 * @returns {Object}
 */
export function extractArmorStats(doc) {
    try {
        const system = doc.system;
        return {
            baseScore: system.armor?.max ?? 0,
            thresholdMajor: system.baseThresholds?.major ?? 0,
            thresholdSevere: system.baseThresholds?.severe ?? 0,
            features: readFeatures(system.itemFeatures, CONFIG.DH.ITEM.allArmorFeatures())
        };
    } catch (err) {
        console.error(`${MODULE_ID} | Error extracting armor stats:`, err);
        return { baseScore: 0, thresholdMajor: 0, thresholdSevere: 0, features: [] };
    }
}

/**
 * Formats an item for comparison display (used by the comparison tooltip).
 * @param {Item} item - The item to format
 * @returns {Object|null}
 */
export function formatItemForComparison(item) {
    if (!item) return null;
    const isWeapon = item.type === "weapon";
    const rawDesc = item.system.description ?? "";
    const base = {
        name: item.name, img: item.img,
        tier: getItemTier(item),
        description: cleanDescription(rawDesc),
        isWeapon
    };
    if (isWeapon) return { ...base, ...extractWeaponStats(item) };
    return { ...base, ...extractArmorStats(item) };
}

/**
 * Builds the full tooltip HTML for an item, merging the text description and
 * any weapon/armor features into a single string safe for `data-item-desc`.
 * Uses only tags permitted by the tooltip sanitizer: <p>, <br>, <hr>, <strong>.
 *
 * @param {Item} doc - The item document
 * @param {string} cleanDesc - Pre-cleaned description HTML
 * @returns {string} Combined tooltip HTML, or empty string if nothing to show
 */
export function buildTooltipContent(doc, cleanDesc) {
    let features = [];
    if (doc.type === "weapon") {
        features = extractWeaponStats(doc).features || [];
    } else if (doc.type === "armor") {
        features = extractArmorStats(doc).features || [];
    }

    if (features.length === 0) return cleanDesc;

    const featuresHtml = features
        .map(f => `<p><strong>${foundry.utils.escapeHTML(f.name)}:</strong> ${f.description}</p>`)
        .join("");

    if (cleanDesc) return `${cleanDesc}<hr>${featuresHtml}`;
    return featuresHtml;
}
