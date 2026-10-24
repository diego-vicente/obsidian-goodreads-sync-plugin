import { App, Modal, Notice, Setting, ButtonComponent } from "obsidian";
import {
	GoodreadsAuth,
	GoodreadsBook,
	searchBooks,
	getBookDetails,
} from "./goodreads";
import type { VaultBook } from "./vault-scanner";

export interface LinkResult {
	goodreadsId: string;
	goodreadsTitle: string;
	coverUrl: string;
}

/**
 * Modal that prompts the user to link a vault book note to a Goodreads book.
 * Offers auto-search by title/author, manual search, and a skip option.
 */
export class LinkBookModal extends Modal {
	private auth: GoodreadsAuth;
	private book: VaultBook;
	private onLink: (result: LinkResult | null) => void;
	private onSkipAll: (() => void) | null;
	private resultsEl: HTMLElement;

	constructor(
		app: App,
		auth: GoodreadsAuth,
		book: VaultBook,
		onLink: (result: LinkResult | null) => void,
		onSkipAll: (() => void) | null = null
	) {
		super(app);
		this.auth = auth;
		this.book = book;
		this.onLink = onLink;
		this.onSkipAll = onSkipAll;
	}

	async onOpen(): Promise<void> {
		const { contentEl } = this;
		contentEl.empty();

		contentEl.createEl("h3", { text: "Link to Goodreads" });
		contentEl.createEl("p", {
			text: `"${this.book.title}" by ${this.book.authors || "unknown author"} has no Goodreads ID. Search for it below or skip.`,
		});

		// Search row
		const searchRow = contentEl.createDiv("goodreads-search-row");
		const searchInput = searchRow.createEl("input", {
			type: "text",
			placeholder: "Search Goodreads...",
			cls: "goodreads-search-input",
			value: `${this.book.title} ${this.book.authors}`.trim(),
		});

		new ButtonComponent(searchRow)
			.setButtonText("Search")
			.setCta()
			.onClick(() => this.doSearch(searchInput.value));

		searchInput.addEventListener("keydown", (e: KeyboardEvent) => {
			if (e.key === "Enter") {
				e.preventDefault();
				this.doSearch(searchInput.value);
			}
		});

		this.resultsEl = contentEl.createDiv("goodreads-search-results");

		// Actions
		const actions = contentEl.createDiv("modal-button-container");
		new ButtonComponent(actions)
			.setButtonText("Skip this book")
			.onClick(() => {
				this.close();
				this.onLink(null);
			});

		if (this.onSkipAll) {
			new ButtonComponent(actions)
				.setButtonText("Skip all")
				.onClick(() => {
					this.close();
					this.onSkipAll!();
				});
		}

		// Auto-search on open
		const query = `${this.book.title} ${this.book.authors}`.trim();
		if (query) {
			await this.doSearch(query);
		}
	}

	onClose(): void {
		this.contentEl.empty();
	}

	private async doSearch(query: string): Promise<void> {
		query = query.trim();
		if (!query) return;

		this.resultsEl.empty();
		this.resultsEl.setText("Searching...");

		try {
			const results = await searchBooks(this.auth, query, "");
			this.resultsEl.empty();

			if (results.length === 0) {
				this.resultsEl.setText("No results found.");
				return;
			}

			for (const result of results) {
				this.renderResult(result);
			}
		} catch {
			this.resultsEl.empty();
			this.resultsEl.setText("Search failed. Check your connection.");
		}
	}

	private renderResult(result: GoodreadsBook): void {
		const item = this.resultsEl.createDiv("goodreads-search-result-item");

		const info = item.createDiv("goodreads-search-info");
		info.createEl("strong", { text: result.title });
		info.createEl("span", {
			text: ` by ${result.author}`,
			cls: "goodreads-search-meta",
		});

		new ButtonComponent(item)
			.setButtonText("Link")
			.setCta()
			.onClick(async () => {
				new Notice(`Fetching details for "${result.title}"...`);
				let coverUrl = "";
				const details = await getBookDetails(result.id);
				if (details) {
					coverUrl = details.coverUrl;
				}
				this.close();
				this.onLink({
					goodreadsId: result.id,
					goodreadsTitle: result.title,
					coverUrl,
				});
			});
	}
}

/**
 * Show link modals for a list of unlinked books, one at a time.
 * Returns a map of file paths to link results (skipped books are omitted).
 */
export async function promptForUnlinkedBooks(
	app: App,
	auth: GoodreadsAuth,
	unlinkedBooks: VaultBook[]
): Promise<Map<string, LinkResult>> {
	const results = new Map<string, LinkResult>();
	const SKIP_ALL = Symbol("skip-all");

	for (const book of unlinkedBooks) {
		const result = await new Promise<LinkResult | null | typeof SKIP_ALL>((resolve) => {
			const modal = new LinkBookModal(
				app, auth, book,
				(r) => resolve(r),
				() => resolve(SKIP_ALL)
			);
			modal.open();
		});

		if (result === SKIP_ALL) break;
		if (result) {
			results.set(book.file.path, result);
		}
	}

	return results;
}
