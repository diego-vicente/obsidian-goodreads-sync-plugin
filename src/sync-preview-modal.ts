import { App, Modal, ButtonComponent, Setting } from "obsidian";

export interface SyncAction {
	bookTitle: string;
	filePath: string;
	shelfChange?: { from: string; to: string };
	progressChange?: { from: number; to: number; page?: number };
	/** Import status from Goodreads into frontmatter (shelf name → local status value) */
	statusImport?: { shelf: string; localValue: string };
	/** Import cover image from Goodreads into frontmatter and body */
	coverImport?: { coverUrl: string };
	enabled: boolean;
}

/**
 * Modal that shows all pending sync actions and lets the user
 * toggle individual ones before committing to Goodreads.
 */
export class SyncPreviewModal extends Modal {
	private actions: SyncAction[];
	private onConfirm: (actions: SyncAction[]) => void;

	constructor(
		app: App,
		actions: SyncAction[],
		onConfirm: (confirmed: SyncAction[]) => void
	) {
		super(app);
		this.actions = actions;
		this.onConfirm = onConfirm;
	}

	onOpen(): void {
		const { contentEl } = this;
		contentEl.empty();
		contentEl.addClass("goodreads-sync-preview");

		contentEl.createEl("h3", { text: "Goodreads sync preview" });
		contentEl.createEl("p", {
			text: `${this.actions.length} action(s) to sync. Uncheck any you want to skip.`,
		});

		for (const action of this.actions) {
			const desc = this.describeAction(action);

			new Setting(contentEl)
				.setName(action.bookTitle)
				.setDesc(desc)
				.addToggle((toggle) =>
					toggle.setValue(action.enabled).onChange((value) => {
						action.enabled = value;
					})
				);
		}

		const buttons = contentEl.createDiv("modal-button-container");

		new ButtonComponent(buttons)
			.setButtonText("Sync selected")
			.setCta()
			.onClick(() => {
				this.close();
				this.onConfirm(this.actions.filter((a) => a.enabled));
			});

		new ButtonComponent(buttons)
			.setButtonText("Cancel")
			.onClick(() => {
				this.close();
				this.onConfirm([]);
			});
	}

	onClose(): void {
		this.contentEl.empty();
	}

	private describeAction(action: SyncAction): string {
		const parts: string[] = [];

		if (action.statusImport) {
			parts.push(
				`Import status: "${action.statusImport.shelf}" \u2192 set ${action.statusImport.localValue} in frontmatter`
			);
		}

		if (action.shelfChange) {
			const from = action.shelfChange.from || "none";
			parts.push(`Shelf: ${from} \u2192 ${action.shelfChange.to}`);
		}

		if (action.progressChange) {
			const from = action.progressChange.from;
			const to = action.progressChange.to;
			if (action.progressChange.page !== undefined) {
				parts.push(`Progress: ${from}% \u2192 ${to}% (page ${action.progressChange.page})`);
			} else {
				parts.push(`Progress: ${from}% \u2192 ${to}%`);
			}
		}

		if (action.coverImport) {
			parts.push("Add cover image");
		}

		return parts.join(" | ");
	}
}

/**
 * Show the sync preview and return only the actions the user confirmed.
 */
export function showSyncPreview(
	app: App,
	actions: SyncAction[]
): Promise<SyncAction[]> {
	return new Promise((resolve) => {
		const modal = new SyncPreviewModal(app, actions, resolve);
		modal.open();
	});
}
