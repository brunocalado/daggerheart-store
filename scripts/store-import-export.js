/*!
 * Daggerheart: Store
 * 2025 https://github.com/brunocalado
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License version 3.
 */

import { MODULE_ID, EXPORTABLE_SETTINGS } from "./store-constants.js";
import { parseWhole, readDialogForm, CANCEL_BUTTON } from "./store-utils.js";

const { ApplicationV2, HandlebarsApplicationMixin, DialogV2 } = foundry.applications.api;
const { escapeHTML, getType } = foundry.utils;

/**
 * The settings in a file, or in one of its profiles, that this store can use. Foundry stores any
 * value in an object or array setting, and the store would then fail when it reads it.
 * @param {Object} imported
 * @param {Set<string>} refused - Receives the names of the settings of the wrong type
 * @returns {Object}
 */
function readSettings(imported, refused) {
    const settings = {};
    for (const key of EXPORTABLE_SETTINGS) {
        const value = imported?.[key];
        if (value === undefined) continue;
        if (getType(value) === getType(game.settings.get(MODULE_ID, key))) settings[key] = value;
        else refused.add(key);
    }
    for (const key of ["vendorRelationLevels", "vendorRelationships"]) {
        if (!settings[key]) continue;
        settings[key] = Object.fromEntries(Object.entries(settings[key]).map(([id, number]) => [id, parseWhole(number)]));
    }
    return settings;
}

/**
 * @param {string} name - Name of an imported profile
 * @param {Object} profiles - The profiles the store has
 * @returns {string} A name that replaces none of them
 */
function getFreeProfileName(name, profiles) {
    let free = name;
    for (let copy = 1; profiles[free]; copy++) free = `${name} (Imported${copy > 1 ? ` ${copy}` : ""})`;
    return free;
}

/**
 * Import / Export Application
 * Allows GMs to export and import all store configuration as JSON.
 */
export class StoreImportExport extends HandlebarsApplicationMixin(ApplicationV2) {
    static DEFAULT_OPTIONS = {
        id: "daggerheart-store-import-export",
        tag: "form",
        window: {
            title: "Import / Export",
            icon: "fas fa-file-import",
            resizable: false
        },
        position: { width: 520, height: "auto" },
        classes: ["daggerheart-store-import-export"],
        actions: {
            exportData: StoreImportExport.prototype._onExport,
            importData: StoreImportExport.prototype._onImport
        }
    };

    static PARTS = {
        main: {
            template: "modules/daggerheart-store/templates/store-import-export.hbs"
        }
    };

    async _prepareContext(options) {
        return {};
    }

    // -- EXPORT --

    async _onExport(event, target) {
        const settings = {};
        for (const key of EXPORTABLE_SETTINGS) {
            settings[key] = game.settings.get(MODULE_ID, key);
        }

        const allProfiles = foundry.utils.deepClone(game.settings.get(MODULE_ID, "storeProfiles"));
        delete allProfiles["Default"];

        const exportData = {
            module: MODULE_ID,
            version: 1,
            exportDate: new Date().toISOString(),
            settings,
            profiles: allProfiles
        };

        const json = JSON.stringify(exportData, null, 2);
        const filename = `daggerheart-store-export-${new Date().toISOString().slice(0, 10)}.json`;
        foundry.utils.saveDataToFile(json, "application/json", filename);

        ui.notifications.info("Store configuration exported successfully.");
    }

    // -- IMPORT --

    async _onImport(event, target) {
        const file = await this._pickFile();
        if (!file) return;

        let data;
        try {
            const text = await file.text();
            data = JSON.parse(text);
        } catch (err) {
            return ui.notifications.error("Invalid JSON file. Could not parse.");
        }

        if (data?.module !== MODULE_ID || getType(data.settings) !== "Object") {
            return ui.notifications.error("This file is not a valid Daggerheart Store export.");
        }

        const refused = new Set();
        const settings = readSettings(data.settings, refused);
        const profiles = Object.fromEntries(Object.entries(data.profiles ?? {})
            .filter(([name]) => name !== "Default")
            .map(([name, profile]) => [name, readSettings(profile, refused)]));
        if (refused.size) {
            ui.notifications.warn(`The file has values of the wrong type, which will not be imported: ${[...refused].join(", ")}.`);
        }

        const profileNames = Object.keys(profiles);
        const hasProfiles = profileNames.length > 0;

        let profileSelectHtml = "";
        if (hasProfiles) {
            const opts = profileNames.map(escapeHTML).map(n => `<option value="${n}">${n}</option>`).join("");
            profileSelectHtml = `
                <div class="store-dialog-input-group" style="margin-top: 8px;">
                    <label>Select a profile:</label>
                    <select name="selectedProfile">${opts}</select>
                </div>`;
        }

        const choice = await DialogV2.wait({
            window: { title: "Import Options", icon: "fas fa-file-import" },
            content: `
                <div class="store-dialog-content">
                    <h3 class="store-dialog-header" style="color: #D4AF37;">Import Store Data</h3>
                    <p class="store-dialog-message">File loaded successfully. Choose how to import:</p>
                    <p class="store-dialog-description">
                        <b>Overwrite</b> — Replace all current settings with imported data.<br>
                        <b>Merge</b> — Add imported data on top of current settings.<br>
                        ${hasProfiles ? "<b>Import Profile</b> — Add a single profile from the file." : ""}
                    </p>
                    ${hasProfiles ? profileSelectHtml : ""}
                </div>`,
            classes: ["dhs-dialog"],
            modal: true,
            buttons: [
                { action: "overwrite", label: "Import All (Overwrite)", icon: "fas fa-file-import" },
                { action: "merge", label: "Import All (Merge)", icon: "fas fa-plus-circle" },
                ...(hasProfiles ? [{
                    action: "profile", label: "Import Profile", icon: "fas fa-user-cog",
                    callback: readDialogForm
                }] : []),
                CANCEL_BUTTON
            ]
        });

        if (choice === "overwrite") {
            await this._importOverwrite(settings, profiles);
        } else if (choice === "merge") {
            await this._importMerge(settings, profiles);
        } else if (choice) {
            const [name] = await this._importProfiles({ [choice.selectedProfile]: profiles[choice.selectedProfile] });
            ui.notifications.info(`Profile "${name}" imported successfully.`);
        }
    }

    /**
     * Open a file picker dialog and return the selected File (or null).
     */
    _pickFile() {
        return new Promise(resolve => {
            const input = document.createElement("input");
            input.type = "file";
            input.accept = ".json";
            input.addEventListener("change", () => {
                resolve(input.files?.[0] || null);
            });
            input.addEventListener("cancel", () => resolve(null));
            input.click();
        });
    }

    /**
     * Overwrite all settings with imported data.
     */
    async _importOverwrite(settings, profiles) {
        for (const [key, value] of Object.entries(settings)) {
            await game.settings.set(MODULE_ID, key, value);
        }
        await game.settings.set(MODULE_ID, "storeProfiles", { "Default": {}, ...profiles });
        await game.settings.set(MODULE_ID, "currentProfile", "Default");

        ui.notifications.info("Store configuration imported (overwrite). All settings replaced.");
    }

    /**
     * Merge imported data into current settings: lists and tables grow, single values stay.
     */
    async _importMerge(settings, profiles) {
        for (const [key, value] of Object.entries(settings)) {
            const current = game.settings.get(MODULE_ID, key);
            if (Array.isArray(current)) {
                // Some entries are objects, which are never equal to each other: compare their text.
                const known = new Set(current.map(entry => JSON.stringify(entry)));
                const added = value.filter(entry => !known.has(JSON.stringify(entry)));
                await game.settings.set(MODULE_ID, key, [...current, ...added]);
            } else if (getType(current) === "Object") {
                await game.settings.set(MODULE_ID, key, { ...current, ...value });
            }
        }
        await this._importProfiles(profiles);

        ui.notifications.info("Store configuration imported (merge). Data added to current settings.");
    }

    /**
     * Add imported profiles to the store's own, renaming those whose name is taken.
     * @param {Object} imported
     * @returns {Promise<string[]>} The names they were given
     */
    async _importProfiles(imported) {
        const profiles = foundry.utils.deepClone(game.settings.get(MODULE_ID, "storeProfiles"));
        const names = Object.entries(imported).map(([name, profile]) => {
            const free = getFreeProfileName(name, profiles);
            profiles[free] = profile;
            return free;
        });
        await game.settings.set(MODULE_ID, "storeProfiles", profiles);
        return names;
    }
}
