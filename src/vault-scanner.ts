import { App, TFile, TFolder, CachedMetadata } from "obsidian";

export interface VaultBook {
	file: TFile;
	title: string;
	authors: string;
	goodreadsId: string;
	/** 0–1 progress value, computed from frontmatter */
	progress: number;
	/** Whether this book has a known Goodreads edition (via page-based tracking) */
	hasPageTracking: boolean;
	currentPage: number;
	totalPages: number;
	/** Value of the user-configured status field (e.g. "reading", "read") */
	status: string;
}

/**
 * Scan a vault folder for book notes and extract progress info from frontmatter.
 *
 * Supports two progress modes:
 * - Page-based: `current_page` and `total_pages` in frontmatter (OCR plugin style)
 * - Percentage-based: `progress` as 0–1 float in frontmatter (KOReader style)
 *
 * Books without a `goodreads_id` are returned as unlinked (goodreadsId = "").
 */
export function scanForBooks(app: App, folder: string, statusField: string, source?: string): VaultBook[] {
	const books: VaultBook[] = [];
	const root = app.vault.getAbstractFileByPath(folder);

	if (!root || !(root instanceof TFolder)) {
		return books;
	}

	for (const file of root.children) {
		if (!(file instanceof TFile) || file.extension !== "md") continue;

		const cache = app.metadataCache.getFileCache(file);
		if (!cache?.frontmatter) continue;

		const fm = cache.frontmatter;

		// Only consider notes tagged as books
		if (!isBookNote(fm)) continue;

		// If source filter is set, skip notes from other sources
		if (source && fm.source && fm.source !== source) continue;

		const title = extractTitle(fm, file);
		const authors = extractAuthors(fm);
		const goodreadsId = String(fm.goodreads_id ?? "");

		const currentPage = Number(fm.current_page) || 0;
		const totalPages = Number(fm.total_pages) || 0;
		const progressValue = Number(fm.progress) || 0;
		const status = String(fm[statusField] ?? "");

		const hasPageTracking = totalPages > 0;
		let progress: number;

		if (hasPageTracking && currentPage > 0) {
			progress = Math.min(currentPage / totalPages, 1);
		} else if (progressValue > 0) {
			progress = Math.min(progressValue, 1);
		} else {
			progress = 0;
		}

		books.push({
			file,
			title,
			authors,
			goodreadsId,
			progress,
			hasPageTracking,
			currentPage,
			totalPages,
			status,
		});
	}

	return books;
}

function isBookNote(fm: CachedMetadata["frontmatter"]): boolean {
	if (!fm) return false;
	// Match notes with type containing "Book"
	const typeField = String(fm.type ?? "");
	if (typeField.includes("Book")) return true;
	// Also match if tags include "highlights"
	const tags = fm.tags;
	if (Array.isArray(tags) && tags.includes("highlights")) return true;
	return false;
}

function extractTitle(fm: CachedMetadata["frontmatter"], file: TFile): string {
	if (!fm) return file.basename;
	// Use first alias if available
	const aliases = fm.aliases;
	if (Array.isArray(aliases) && aliases.length > 0) {
		return String(aliases[0]);
	}
	return file.basename;
}

function extractAuthors(fm: CachedMetadata["frontmatter"]): string {
	if (!fm) return "";
	const author = fm.author;
	if (Array.isArray(author)) {
		return author.map((a) => String(a).replace(/\[\[|\]\]/g, "")).join(", ");
	}
	if (typeof author === "string") {
		return author.replace(/\[\[|\]\]/g, "");
	}
	return "";
}
