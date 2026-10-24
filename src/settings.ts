import { App, Notice, PluginSettingTab, Setting } from "obsidian";
import type GoodreadsSyncPlugin from "./main";

export interface BookMapping {
	goodreadsId: string;
	goodreadsTitle: string;
	coverUrl: string;
	lastSyncedPercent: number;
	lastSyncedStatus: string;
}

export interface GoodreadsSyncSettings {
	bookFolders: string[];
	statusField: string;
	shelfMappings: Record<string, string>;
	oauthToken: string;
	oauthTokenSecret: string;
	userId: string;
	bookMappings: Record<string, BookMapping>;
}

export const DEFAULT_SETTINGS: GoodreadsSyncSettings = {
	bookFolders: ["Reference/Books"],
	statusField: "status",
	shelfMappings: {
		"to-read": "to-read",
		"reading": "currently-reading",
		"read": "read",
		"stopped": "stopped-reading",
	},
	oauthToken: "",
	oauthTokenSecret: "",
	userId: "",
	bookMappings: {},
};

export class GoodreadsSyncSettingTab extends PluginSettingTab {
	plugin: GoodreadsSyncPlugin;

	constructor(app: App, plugin: GoodreadsSyncPlugin) {
		super(app, plugin);
		this.plugin = plugin;
	}

	display(): void {
		const { containerEl } = this;
		containerEl.empty();

		this.displayAuthSettings(containerEl);
		this.displayFolderSettings(containerEl);
		this.displayShelfMappings(containerEl);
		this.displayMappingsInfo(containerEl);
	}

	private displayAuthSettings(containerEl: HTMLElement): void {
		const isAuthorized = !!this.plugin.settings.oauthToken;

		if (isAuthorized) {
			new Setting(containerEl)
				.setName("Goodreads account")
				.setDesc(`Authorized (user ID: ${this.plugin.settings.userId}).`)
				.addButton((button) =>
					button.setButtonText("Disconnect").onClick(async () => {
						this.plugin.settings.oauthToken = "";
						this.plugin.settings.oauthTokenSecret = "";
						this.plugin.settings.userId = "";
						await this.plugin.saveSettings();
						new Notice("Goodreads account disconnected.");
						this.display();
					})
				);
		} else {
			const hasPending = !!this.plugin.pendingAuth;

			if (!hasPending) {
				new Setting(containerEl)
					.setName("Step 1: Authorize with Goodreads")
					.setDesc(
						"Opens Goodreads in your browser. Allow the app, then come back here for step 2."
					)
					.addButton((button) =>
						button
							.setButtonText("Open Goodreads")
							.setCta()
							.onClick(async () => {
								await this.plugin.startGoodreadsAuth();
								this.display();
							})
					);
			} else {
				new Setting(containerEl)
					.setName("Step 2: Complete authorization")
					.setDesc(
						"After allowing the app in your browser, click here to finish."
					)
					.addButton((button) =>
						button
							.setButtonText("Complete authorization")
							.setCta()
							.onClick(async () => {
								await this.plugin.completeGoodreadsAuth();
								this.display();
							})
					);
			}
		}
	}

	private displayFolderSettings(containerEl: HTMLElement): void {
		const folders = this.plugin.settings.bookFolders;

		new Setting(containerEl)
			.setName("Book folders")
			.setDesc(
				"Vault folders to scan for book notes. One per line."
			)
			.addTextArea((text) =>
				text
					.setPlaceholder("Reference/Books")
					.setValue(folders.join("\n"))
					.onChange(async (value) => {
						this.plugin.settings.bookFolders = value
							.split("\n")
							.map((f) => f.trim())
							.filter(Boolean);
						await this.plugin.saveSettings();
					})
			);
	}

	private displayShelfMappings(containerEl: HTMLElement): void {
		new Setting(containerEl)
			.setName("Status field")
			.setDesc(
				"Frontmatter attribute that holds the reading status (e.g. \"status\")."
			)
			.addText((text) =>
				text
					.setPlaceholder("status")
					.setValue(this.plugin.settings.statusField)
					.onChange(async (value) => {
						this.plugin.settings.statusField = value.trim() || "status";
						await this.plugin.saveSettings();
					})
			);

		const mappings = this.plugin.settings.shelfMappings;

		new Setting(containerEl)
			.setName("Shelf mappings")
			.setDesc(
				"Map frontmatter status values to Goodreads shelves. " +
				"When the status field changes, the book is moved to the corresponding shelf."
			)
			.addButton((button) =>
				button
					.setButtonText("Restore defaults")
					.onClick(async () => {
						this.plugin.settings.shelfMappings = {
							...DEFAULT_SETTINGS.shelfMappings,
						};
						await this.plugin.saveSettings();
						this.display();
					})
			);

		for (const [statusValue, shelf] of Object.entries(mappings)) {
			const setting = new Setting(containerEl);
			setting.settingEl.addClass("goodreads-shelf-mapping-row");

			setting
				.addText((text) =>
					text
						.setPlaceholder("frontmatter value")
						.setValue(statusValue)
						.onChange(async (newKey) => {
							newKey = newKey.trim();
							if (newKey && newKey !== statusValue) {
								delete this.plugin.settings.shelfMappings[statusValue];
								this.plugin.settings.shelfMappings[newKey] = shelf;
								await this.plugin.saveSettings();
							}
						})
				)
				.addText((text) =>
					text
						.setPlaceholder("Goodreads shelf")
						.setValue(shelf)
						.onChange(async (value) => {
							if (value.trim()) {
								this.plugin.settings.shelfMappings[statusValue] =
									value.trim();
							}
							await this.plugin.saveSettings();
						})
				)
				.addButton((button) =>
					button
						.setIcon("trash")
						.setTooltip("Remove mapping")
						.onClick(async () => {
							delete this.plugin.settings.shelfMappings[statusValue];
							await this.plugin.saveSettings();
							this.display();
						})
				);
		}

		// Add new mapping row
		let newStatusValue = "";
		let newShelf = "";

		const addSetting = new Setting(containerEl);
		addSetting.settingEl.addClass("goodreads-shelf-mapping-row");

		addSetting
			.addText((text) =>
				text.setPlaceholder("frontmatter value").onChange((value) => {
					newStatusValue = value.trim();
				})
			)
			.addText((text) =>
				text.setPlaceholder("Goodreads shelf").onChange((value) => {
					newShelf = value.trim();
				})
			)
			.addButton((button) =>
				button
					.setButtonText("Add")
					.setCta()
					.onClick(async () => {
						if (newStatusValue && newShelf) {
							this.plugin.settings.shelfMappings[newStatusValue] =
								newShelf;
							await this.plugin.saveSettings();
							this.display();
						} else {
							new Notice("Both fields are required.");
						}
					})
			);
	}

	private displayMappingsInfo(containerEl: HTMLElement): void {
		const mappingCount = Object.keys(
			this.plugin.settings.bookMappings
		).length;

		new Setting(containerEl)
			.setName("Book mappings")
			.setDesc(
				`${mappingCount} book(s) linked to Goodreads. Unlinked books will prompt you during sync.`
			);

		if (mappingCount > 0) {
			new Setting(containerEl)
				.setName("Clear all mappings")
				.setDesc("Remove all stored book-to-Goodreads links.")
				.addButton((button) =>
					button
						.setButtonText("Clear")
						.setWarning()
						.onClick(async () => {
							this.plugin.settings.bookMappings = {};
							await this.plugin.saveSettings();
							new Notice("All book mappings cleared.");
							this.display();
						})
				);
		}
	}
}
