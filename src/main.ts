import { App, Modal, Notice, Plugin, Setting, TFile } from "obsidian";
import {
	DEFAULT_SETTINGS,
	GoodreadsSyncSettings,
	GoodreadsSyncSettingTab,
} from "./settings";
import {
	GoodreadsAuth,
	PendingAuth,
	startAuthorization,
	completeAuthorization,
	addToShelf,
	updateProgress,
	updateProgressByPage,
	getRemoteBookState,
	getBookDetails,
} from "./goodreads";
import { scanForBooks, VaultBook } from "./vault-scanner";
import { promptForUnlinkedBooks } from "./link-book-modal";
import { SyncAction, showSyncPreview } from "./sync-preview-modal";

export default class GoodreadsSyncPlugin extends Plugin {
	settings: GoodreadsSyncSettings;
	pendingAuth: PendingAuth | null = null;

	async onload(): Promise<void> {
		await this.loadSettings();

		this.addRibbonIcon("book-open-check", "Sync to Goodreads", () => {
			this.syncToGoodreads();
		});

		this.addCommand({
			id: "sync-to-goodreads",
			name: "Sync reading progress to Goodreads",
			callback: () => this.syncToGoodreads(),
		});

		this.addCommand({
			id: "open-book-cover",
			name: "Open book cover in browser",
			callback: () => {
				new GoodreadsUrlModal(this.app, "Open book cover", "Open cover", (bookId) => {
					this.openBookCover(bookId);
				}).open();
			},
		});

		this.addCommand({
			id: "link-to-goodreads",
			name: "Link current note to Goodreads book",
			checkCallback: (checking: boolean) => {
				const file = this.app.workspace.getActiveFile();
				if (!file) return false;
				if (!checking) {
					new GoodreadsUrlModal(this.app, "Link to Goodreads", "Link", (bookId) => {
						this.linkNoteToGoodreads(file, bookId);
					}).open();
				}
				return true;
			},
		});

		this.addSettingTab(new GoodreadsSyncSettingTab(this.app, this));
	}

	// --- Auth flow (called from settings tab) ---

	async startGoodreadsAuth(): Promise<void> {
		try {
			new Notice("Opening Goodreads authorization in browser...");
			this.pendingAuth = await startAuthorization();
			new Notice(
				"Authorize the app in your browser, then come back and click 'Complete authorization'."
			);
		} catch (err) {
			new Notice(`Failed to start authorization: ${err}`);
		}
	}

	async completeGoodreadsAuth(): Promise<void> {
		if (!this.pendingAuth) {
			new Notice("No pending authorization. Click 'Authorize' first.");
			return;
		}
		try {
			const auth = await completeAuthorization(this.pendingAuth);
			this.settings.oauthToken = auth.oauthToken;
			this.settings.oauthTokenSecret = auth.oauthTokenSecret;
			this.settings.userId = auth.userId;
			this.pendingAuth = null;
			await this.saveSettings();
			new Notice(`Goodreads authorized! User ID: ${auth.userId}`);
		} catch (err) {
			new Notice(`Authorization failed: ${err}`);
		}
	}

	// --- Sync logic ---

	private getAuth(): GoodreadsAuth | null {
		const { oauthToken, oauthTokenSecret, userId } = this.settings;
		if (!oauthToken || !oauthTokenSecret) return null;
		return { oauthToken, oauthTokenSecret, userId };
	}

	private async syncToGoodreads(): Promise<void> {
		const auth = this.getAuth();
		if (!auth) {
			new Notice(
				"Goodreads not authorized. Go to plugin settings to connect your account."
			);
			return;
		}

		// Scan all configured folders for book notes
		const allBooks: VaultBook[] = [];
		for (const folder of this.settings.bookFolders) {
			const books = scanForBooks(this.app, folder, this.settings.statusField);
			allBooks.push(...books);
		}

		if (allBooks.length === 0) {
			new Notice("No book notes found in the configured folders.");
			return;
		}

		// Separate linked and unlinked books
		const linkedBooks: VaultBook[] = [];
		const unlinkedBooks: VaultBook[] = [];

		for (const book of allBooks) {
			const mappingKey = book.file.path;
			const mapping = this.settings.bookMappings[mappingKey];

			if (book.goodreadsId || mapping) {
				linkedBooks.push(book);
			} else {
				unlinkedBooks.push(book);
			}
		}

		// Prompt user to link unlinked books
		if (unlinkedBooks.length > 0) {
			new Notice(
				`Found ${unlinkedBooks.length} unlinked book(s). Prompting to link...`
			);
			const linkResults = await promptForUnlinkedBooks(
				this.app,
				auth,
				unlinkedBooks
			);

			for (const [filePath, result] of linkResults) {
				this.settings.bookMappings[filePath] = {
					goodreadsId: result.goodreadsId,
					goodreadsTitle: result.goodreadsTitle,
					coverUrl: result.coverUrl,
					lastSyncedPercent: -1,
					lastSyncedStatus: "",
				};
				const book = unlinkedBooks.find((b) => b.file.path === filePath);
				if (book) {
					book.goodreadsId = result.goodreadsId;
					linkedBooks.push(book);
				}

				// Write cover to frontmatter if available
				if (result.coverUrl) {
					await this.writeCoverToFrontmatter(filePath, result.coverUrl);
				}
			}
			await this.saveSettings();
		}

		// Build list of pending actions
		new Notice("Checking for changes...");
		const pendingActions = await this.computePendingActions(auth, linkedBooks);

		if (pendingActions.length === 0) {
			new Notice("All books are already up to date on Goodreads.");
			return;
		}

		// Show preview and let user toggle actions
		const confirmed = await showSyncPreview(this.app, pendingActions);

		if (confirmed.length === 0) {
			new Notice("Sync cancelled.");
			return;
		}

		// Execute confirmed actions
		await this.executeActions(auth, confirmed);
	}

	private async computePendingActions(
		auth: GoodreadsAuth,
		books: VaultBook[]
	): Promise<SyncAction[]> {
		const actions: SyncAction[] = [];
		const { shelfMappings } = this.settings;

		// Build reverse map: Goodreads shelf → frontmatter status value
		const shelfToStatus = new Map<string, string>();
		for (const [statusValue, shelf] of Object.entries(shelfMappings)) {
			shelfToStatus.set(shelf, statusValue);
		}

		for (const book of books) {
			const mappingKey = book.file.path;
			const isNewMapping = !this.settings.bookMappings[mappingKey];

			// Ensure mapping exists
			if (isNewMapping) {
				const goodreadsId = book.goodreadsId;
				if (!goodreadsId) continue;

				this.settings.bookMappings[mappingKey] = {
					goodreadsId,
					goodreadsTitle: book.title,
					coverUrl: "",
					lastSyncedPercent: -1,
					lastSyncedStatus: "",
				};
			}

			// TODO: remove this migration once all mappings have been backfilled
			// Backfill stale mappings that were created before remote-state seeding
			const needsBackfill = (this.settings.bookMappings[mappingKey]?.lastSyncedPercent ?? -1) < 0;
			if (needsBackfill) {
				const gid = this.settings.bookMappings[mappingKey]!.goodreadsId;
				const remote = await getRemoteBookState(auth, gid);
				const remoteStatus = remote.shelf
					? shelfToStatus.get(remote.shelf) ?? ""
					: "";
				this.settings.bookMappings[mappingKey]!.lastSyncedPercent = remote.percent;
				this.settings.bookMappings[mappingKey]!.lastSyncedStatus = remoteStatus;
				await this.saveSettings();
			}

			const mapping = this.settings.bookMappings[mappingKey];
			if (!mapping?.goodreadsId) continue;

			const action: SyncAction = {
				bookTitle: book.title,
				filePath: mappingKey,
				enabled: true,
			};

			let hasChange = false;

			if (book.status) {
				// Local status exists — push to Goodreads if changed
				const lastStatus = mapping.lastSyncedStatus ?? "";
				if (book.status !== lastStatus) {
					const targetShelf = shelfMappings[book.status];
					if (targetShelf) {
						action.shelfChange = { from: lastStatus, to: targetShelf };
						hasChange = true;
					}
				}
				} else {
				// No local status — try to import from Goodreads
				// For existing mappings without status, fetch remote now.
				// For new mappings we already fetched during init above.
				const remote = isNewMapping
					? null
					: await getRemoteBookState(auth, mapping.goodreadsId);
				const remoteShelf = isNewMapping
					? this.findShelfForStatus(mapping.lastSyncedStatus)
					: remote?.shelf ?? null;

				if (remoteShelf) {
					const localValue = shelfToStatus.get(remoteShelf);
					if (localValue) {
						action.statusImport = {
							shelf: remoteShelf,
							localValue,
						};
						hasChange = true;
					}
				}
			}

			// Progress change
			const percentInt = Math.round(book.progress * 100);
			const lastSyncedPercent = mapping.lastSyncedPercent ?? 0;

			if (percentInt !== lastSyncedPercent && book.progress > 0) {
				action.progressChange = {
					from: lastSyncedPercent,
					to: percentInt,
					page: book.hasPageTracking && book.currentPage > 0
						? book.currentPage
						: undefined,
				};
				hasChange = true;
			}

			// Cover import: check if note is missing a cover
			const file = this.app.vault.getAbstractFileByPath(mappingKey);
			if (file instanceof TFile) {
				const content = await this.app.vault.read(file);
				if (!/^cover:/m.test(content)) {
					let coverUrl = mapping.coverUrl;
					if (!coverUrl) {
						const details = await getBookDetails(mapping.goodreadsId);
						if (details?.coverUrl) {
							coverUrl = details.coverUrl;
							mapping.coverUrl = coverUrl;
						}
					}
					if (coverUrl) {
						action.coverImport = { coverUrl };
						hasChange = true;
					}
				}
			}

			if (hasChange) {
				actions.push(action);
			}
		}

		return actions;
	}

	private async executeActions(
		auth: GoodreadsAuth,
		actions: SyncAction[]
	): Promise<void> {
		let synced = 0;
		const { statusField } = this.settings;

		for (const action of actions) {
			try {
				const mapping = this.settings.bookMappings[action.filePath];
				if (!mapping) continue;

				const goodreadsId = mapping.goodreadsId;

				if (action.statusImport) {
					await this.writeStatusToFrontmatter(
						action.filePath,
						statusField,
						action.statusImport.localValue
					);
					mapping.lastSyncedStatus = action.statusImport.localValue;
				}

				if (action.shelfChange) {
					await addToShelf(auth, goodreadsId, action.shelfChange.to);
					const statusValue = this.findStatusForShelf(action.shelfChange.to);
					if (statusValue) {
						mapping.lastSyncedStatus = statusValue;
					}
				}

				if (action.progressChange) {
					if (action.progressChange.page !== undefined) {
						await updateProgressByPage(
							auth,
							goodreadsId,
							action.progressChange.page
						);
					} else {
						await updateProgress(
							auth,
							goodreadsId,
							action.progressChange.to
						);
					}
					mapping.lastSyncedPercent = action.progressChange.to;
				}

				if (action.coverImport) {
					await this.writeCoverToFrontmatter(
						action.filePath,
						action.coverImport.coverUrl
					);
				}

				await this.saveSettings();
				synced++;
			} catch (err) {
				console.error(
					`Failed to sync "${action.bookTitle}" to Goodreads:`,
					err
				);
			}
		}

		new Notice(`Synced ${synced} book(s) to Goodreads.`);
	}

	private async writeStatusToFrontmatter(
		filePath: string,
		field: string,
		value: string
	): Promise<void> {
		const file = this.app.vault.getAbstractFileByPath(filePath);
		if (!(file instanceof TFile)) return;

		const content = await this.app.vault.read(file);
		const fmEnd = this.findFrontmatterEnd(content);

		if (fmEnd === -1) return;

		const fmSection = content.slice(0, fmEnd);
		const rest = content.slice(fmEnd);

		// Check if field already exists (shouldn't if status is empty, but be safe)
		const fieldPattern = new RegExp(`^${field}:.*$`, "m");
		let newFm: string;

		if (fieldPattern.test(fmSection)) {
			newFm = fmSection.replace(fieldPattern, `${field}: ${value}`);
		} else {
			// Insert before closing ---
			newFm = fmSection.trimEnd() + `\n${field}: ${value}\n`;
		}

		await this.app.vault.modify(file, newFm + rest);
	}

	private async writeFrontmatterField(
		filePath: string,
		field: string,
		value: string
	): Promise<void> {
		return this.writeStatusToFrontmatter(filePath, field, value);
	}

	private findFrontmatterEnd(content: string): number {
		if (!content.startsWith("---")) return -1;
		const closing = content.indexOf("\n---", 3);
		if (closing === -1) return -1;
		// Return position of the closing ---
		return closing + 1;
	}

	private findStatusForShelf(shelf: string): string | undefined {
		for (const [status, mappedShelf] of Object.entries(this.settings.shelfMappings)) {
			if (mappedShelf === shelf) return status;
		}
		return undefined;
	}

	private async linkNoteToGoodreads(file: TFile, goodreadsId: string): Promise<void> {
		new Notice("Fetching book details...");
		const details = await getBookDetails(goodreadsId);
		const title = details?.title ?? "";
		const coverUrl = details?.coverUrl ?? "";

		this.settings.bookMappings[file.path] = {
			goodreadsId,
			goodreadsTitle: title,
			coverUrl,
			lastSyncedPercent: -1,
			lastSyncedStatus: "",
		};
		await this.saveSettings();

		await this.writeFrontmatterField(file.path, "goodreads_id", goodreadsId);
		if (coverUrl) {
			await this.writeCoverToFrontmatter(file.path, coverUrl);
		}

		new Notice(`Linked "${file.basename}" to Goodreads (${title || goodreadsId}).`);
	}

	private async openBookCover(goodreadsId: string): Promise<void> {
		new Notice("Fetching book cover...");
		const details = await getBookDetails(goodreadsId);
		if (!details?.coverUrl) {
			new Notice("No cover found for this book.");
			return;
		}
		window.open(details.coverUrl);
	}

	private findShelfForStatus(status: string): string | null {
		return this.settings.shelfMappings[status] ?? null;
	}

	private async writeCoverToFrontmatter(
		filePath: string,
		coverUrl: string
	): Promise<void> {
		// Normalize: strip Goodreads size suffixes for full-resolution
		coverUrl = coverUrl.replace(/\._S[XY]\d+_/, "");

		const file = this.app.vault.getAbstractFileByPath(filePath);
		if (!(file instanceof TFile)) return;

		const content = await this.app.vault.read(file);
		const fmEnd = this.findFrontmatterEnd(content);
		if (fmEnd === -1) return;

		const fmSection = content.slice(0, fmEnd);
		let rest = content.slice(fmEnd);

		// Update or insert cover field in frontmatter
		const fieldPattern = /^cover:.*$/m;
		let newFm: string;

		if (fieldPattern.test(fmSection)) {
			newFm = fmSection.replace(fieldPattern, `cover: ${coverUrl}`);
		} else {
			newFm = fmSection.trimEnd() + `\ncover: ${coverUrl}\n`;
		}

		// Embed cover image at top of body if not already there
		const coverEmbed = `![cover](${coverUrl})`;
		if (!rest.includes("![cover](")) {
			// Insert after the closing --- line
			const closingDashes = rest.indexOf("---");
			if (closingDashes !== -1) {
				const afterDashes = closingDashes + 3;
				rest = rest.slice(0, afterDashes) + `\n\n${coverEmbed}\n` + rest.slice(afterDashes);
			}
		}

		await this.app.vault.modify(file, newFm + rest);
	}

	// --- Settings persistence ---

	async loadSettings(): Promise<void> {
		this.settings = Object.assign(
			{},
			DEFAULT_SETTINGS,
			(await this.loadData()) as Partial<GoodreadsSyncSettings>
		);
	}

	async saveSettings(): Promise<void> {
		await this.saveData(this.settings);
	}
}

const GOODREADS_BOOK_URL_PATTERN = /goodreads\.com\/book\/show\/(\d+)/;

class GoodreadsUrlModal extends Modal {
	private onSubmit: (bookId: string) => void;
	private heading: string;
	private buttonText: string;
	private url = "";

	constructor(app: App, heading: string, buttonText: string, onSubmit: (bookId: string) => void) {
		super(app);
		this.heading = heading;
		this.buttonText = buttonText;
		this.onSubmit = onSubmit;
	}

	onOpen(): void {
		const { contentEl } = this;
		contentEl.createEl("h3", { text: this.heading });

		new Setting(contentEl)
			.setName("Goodreads URL")
			.setDesc("e.g. https://www.goodreads.com/book/show/31743048-fierce-attachments")
			.addText((text) =>
				text.setPlaceholder("https://www.goodreads.com/book/show/...")
					.onChange((value) => (this.url = value))
			);

		new Setting(contentEl).addButton((btn) =>
			btn.setButtonText(this.buttonText).setCta().onClick(() => {
				const match = this.url.match(GOODREADS_BOOK_URL_PATTERN);
				if (!match?.[1]) {
					new Notice("Invalid Goodreads book URL.");
					return;
				}
				this.close();
				this.onSubmit(match[1]);
			})
		);
	}

	onClose(): void {
		this.contentEl.empty();
	}
}
