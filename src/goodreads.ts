import * as crypto from "crypto";
import { requestUrl } from "obsidian";

const GOODREADS_URL = "https://www.goodreads.com";
// Removed from the public history. Set your own Goodreads developer key here.
const CONSUMER_KEY = "";
const CONSUMER_SECRET = "";

export interface GoodreadsAuth {
	oauthToken: string;
	oauthTokenSecret: string;
	userId: string;
}

export interface GoodreadsBook {
	id: string;
	title: string;
	author: string;
}

export interface GoodreadsBookDetails {
	id: string;
	title: string;
	author: string;
	coverUrl: string;
}

export interface PendingAuth {
	requestToken: string;
	requestTokenSecret: string;
}

// --- OAuth 1.0a signing ---

function percentEncode(str: string): string {
	return encodeURIComponent(str).replace(
		/[!'()*]/g,
		(c) => "%" + c.charCodeAt(0).toString(16).toUpperCase()
	);
}

function generateNonce(): string {
	return crypto.randomBytes(16).toString("hex");
}

function generateTimestamp(): string {
	return Math.floor(Date.now() / 1000).toString();
}

function signRequest(
	method: string,
	url: string,
	params: Record<string, string>,
	consumerSecret: string,
	tokenSecret = ""
): string {
	const sortedKeys = Object.keys(params).sort();
	const paramString = sortedKeys
		.map((k) => `${percentEncode(k)}=${percentEncode(params[k] ?? "")}`)
		.join("&");

	const baseString = [
		method.toUpperCase(),
		percentEncode(url),
		percentEncode(paramString),
	].join("&");

	const signingKey = `${percentEncode(consumerSecret)}&${percentEncode(tokenSecret)}`;
	return crypto
		.createHmac("sha1", signingKey)
		.update(baseString)
		.digest("base64");
}

function buildOAuthParams(token?: string): Record<string, string> {
	const params: Record<string, string> = {
		oauth_consumer_key: CONSUMER_KEY,
		oauth_nonce: generateNonce(),
		oauth_signature_method: "HMAC-SHA1",
		oauth_timestamp: generateTimestamp(),
		oauth_version: "1.0",
	};
	if (token) {
		params.oauth_token = token;
	}
	return params;
}

function buildAuthHeader(params: Record<string, string>): string {
	const parts = Object.keys(params)
		.filter((k) => k.startsWith("oauth_"))
		.sort()
		.map((k) => `${percentEncode(k)}="${percentEncode(params[k] ?? "")}"`)
		.join(", ");
	return `OAuth ${parts}`;
}

async function oauthGet(
	url: string,
	token: string,
	tokenSecret: string
): Promise<string> {
	const oauthParams = buildOAuthParams(token);
	const allParams = { ...oauthParams };
	const urlObj = new URL(url);
	urlObj.searchParams.forEach((v, k) => (allParams[k] = v));

	const baseUrl = url.split("?")[0] ?? url;
	oauthParams.oauth_signature = signRequest(
		"GET",
		baseUrl,
		allParams,
		CONSUMER_SECRET,
		tokenSecret
	);

	const response = await requestUrl({
		url,
		method: "GET",
		headers: { Authorization: buildAuthHeader(oauthParams) },
	});
	return response.text;
}

async function oauthPost(
	url: string,
	body: Record<string, string>,
	token: string,
	tokenSecret: string
): Promise<string> {
	const oauthParams = buildOAuthParams(token);
	const allParams = { ...oauthParams, ...body };

	oauthParams.oauth_signature = signRequest(
		"POST",
		url,
		allParams,
		CONSUMER_SECRET,
		tokenSecret
	);

	const bodyStr = Object.entries(body)
		.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
		.join("&");

	const response = await requestUrl({
		url,
		method: "POST",
		headers: {
			Authorization: buildAuthHeader(oauthParams),
			"Content-Type": "application/x-www-form-urlencoded",
		},
		body: bodyStr,
	});
	return response.text;
}

// --- OAuth authorization flow ---

export async function startAuthorization(): Promise<PendingAuth> {
	const reqTokenUrl = `${GOODREADS_URL}/oauth/request_token`;
	const oauthParams = buildOAuthParams();
	const allParams = { ...oauthParams };
	oauthParams.oauth_signature = signRequest(
		"POST",
		reqTokenUrl,
		allParams,
		CONSUMER_SECRET
	);

	const reqResponse = await requestUrl({
		url: reqTokenUrl,
		method: "POST",
		headers: { Authorization: buildAuthHeader(oauthParams) },
	});

	const reqTokenParams = new URLSearchParams(reqResponse.text);
	const requestToken = reqTokenParams.get("oauth_token");
	const requestTokenSecret = reqTokenParams.get("oauth_token_secret");

	if (!requestToken || !requestTokenSecret) {
		throw new Error("Failed to get request token from Goodreads");
	}

	const authorizeUrl = `${GOODREADS_URL}/oauth/authorize?oauth_token=${requestToken}`;
	const { exec } = require("child_process");
	exec(`open "${authorizeUrl}"`);

	return { requestToken, requestTokenSecret };
}

export async function completeAuthorization(
	pending: PendingAuth
): Promise<GoodreadsAuth> {
	const accessTokenUrl = `${GOODREADS_URL}/oauth/access_token`;
	const accParams = buildOAuthParams(pending.requestToken);
	const accAllParams = { ...accParams };
	accParams.oauth_signature = signRequest(
		"POST",
		accessTokenUrl,
		accAllParams,
		CONSUMER_SECRET,
		pending.requestTokenSecret
	);

	const accResponse = await requestUrl({
		url: accessTokenUrl,
		method: "POST",
		headers: { Authorization: buildAuthHeader(accParams) },
	});

	const accTokenParams = new URLSearchParams(accResponse.text);
	const oauthToken = accTokenParams.get("oauth_token");
	const oauthTokenSecret = accTokenParams.get("oauth_token_secret");

	if (!oauthToken || !oauthTokenSecret) {
		throw new Error(
			"Failed to get access token. Make sure you authorized the app in the browser first."
		);
	}

	const userXml = await oauthGet(
		`${GOODREADS_URL}/api/auth_user`,
		oauthToken,
		oauthTokenSecret
	);
	const userIdMatch = userXml.match(/id="(\d+)"/);
	const userId = userIdMatch?.[1] ?? "";

	return { oauthToken, oauthTokenSecret, userId };
}

// --- Goodreads API methods ---

export async function searchBooks(
	auth: GoodreadsAuth,
	title: string,
	author: string
): Promise<GoodreadsBook[]> {
	const query = encodeURIComponent(`${title} ${author}`.trim());
	const url = `${GOODREADS_URL}/search/search.xml?q=${query}&key=${CONSUMER_KEY}`;

	const xml = await oauthGet(url, auth.oauthToken, auth.oauthTokenSecret);

	const books: GoodreadsBook[] = [];
	const workRegex =
		/<work>[\s\S]*?<best_book[\s\S]*?<id[^>]*>(\d+)<\/id>[\s\S]*?<title>([^<]*)<\/title>[\s\S]*?<name>([^<]*)<\/name>[\s\S]*?<\/best_book>[\s\S]*?<\/work>/g;

	let match;
	while ((match = workRegex.exec(xml)) !== null) {
		const bookId = match[1] ?? "";
		const bookTitle = match[2]?.trim() ?? "";
		const bookAuthor = match[3]?.trim() ?? "";
		if (bookAuthor !== "NOT A BOOK") {
			books.push({ id: bookId, title: bookTitle, author: bookAuthor });
		}
	}

	return books;
}

export async function addToShelf(
	auth: GoodreadsAuth,
	bookId: string,
	shelfName: string
): Promise<void> {
	const url = `${GOODREADS_URL}/shelf/add_to_shelf.xml`;
	await oauthPost(
		url,
		{ name: shelfName, book_id: bookId },
		auth.oauthToken,
		auth.oauthTokenSecret
	);
}

export async function updateProgress(
	auth: GoodreadsAuth,
	bookId: string,
	percent: number
): Promise<void> {
	const url = `${GOODREADS_URL}/user_status.xml`;
	await oauthPost(
		url,
		{
			"user_status[book_id]": bookId,
			"user_status[percent]": String(Math.round(percent)),
		},
		auth.oauthToken,
		auth.oauthTokenSecret
	);
}

export async function updateProgressByPage(
	auth: GoodreadsAuth,
	bookId: string,
	page: number
): Promise<void> {
	const url = `${GOODREADS_URL}/user_status.xml`;
	await oauthPost(
		url,
		{
			"user_status[book_id]": bookId,
			"user_status[page]": String(page),
		},
		auth.oauthToken,
		auth.oauthTokenSecret
	);
}

export async function getBookShelf(
	auth: GoodreadsAuth,
	bookId: string
): Promise<string | null> {
	const url =
		`${GOODREADS_URL}/review/show_by_user_and_book.xml` +
		`?user_id=${auth.userId}&book_id=${bookId}&key=${CONSUMER_KEY}`;
	try {
		const xml = await oauthGet(url, auth.oauthToken, auth.oauthTokenSecret);
		// The response contains <shelves><shelf name="..." .../>...</shelves>
		// The first exclusive shelf is the primary one
		const shelfMatch = xml.match(
			/<shelf[^>]*\bexclusive="true"[^>]*\bname="([^"]+)"/
		);
		if (shelfMatch?.[1]) return shelfMatch[1];
		// Fallback: first shelf
		const anyShelf = xml.match(/<shelf[^>]*\bname="([^"]+)"/);
		return anyShelf?.[1] ?? null;
	} catch {
		return null;
	}
}

export interface RemoteBookState {
	shelf: string | null;
	percent: number;
}

export async function getRemoteBookState(
	auth: GoodreadsAuth,
	bookId: string
): Promise<RemoteBookState> {
	const url =
		`${GOODREADS_URL}/review/show_by_user_and_book.xml` +
		`?user_id=${auth.userId}&book_id=${bookId}&key=${CONSUMER_KEY}`;
	try {
		const xml = await oauthGet(url, auth.oauthToken, auth.oauthTokenSecret);

		// Shelf: prefer exclusive shelf
		const shelfMatch = xml.match(
			/<shelf[^>]*\bexclusive="true"[^>]*\bname="([^"]+)"/
		);
		const shelf = shelfMatch?.[1]
			?? xml.match(/<shelf[^>]*\bname="([^"]+)"/)?.[1]
			?? null;

		// Progress: latest user_status percent
		const statusSection = xml.match(/<user_statuses[\s\S]*?<\/user_statuses>/);
		let percent = 0;
		if (statusSection) {
			const firstPercent = statusSection[0].match(
				/<user_status>[\s\S]*?<percent[^>]*>(\d+)<\/percent>/
			);
			if (firstPercent?.[1]) {
				percent = parseInt(firstPercent[1], 10);
			}
		}

		return { shelf, percent };
	} catch {
		return { shelf: null, percent: 0 };
	}
}

export async function getBookDetails(
	bookId: string
): Promise<GoodreadsBookDetails | null> {
	const url = `${GOODREADS_URL}/book/show/${bookId}.xml?key=${CONSUMER_KEY}`;
	try {
		const response = await requestUrl({ url, method: "GET" });
		const xml = response.text;

		const imageMatch = xml.match(/<image_url>([^<]+)<\/image_url>/);
		const coverUrl = imageMatch?.[1] ?? "";
		const hasCover = coverUrl && !coverUrl.includes("nophoto");

		const titleMatch = xml.match(/<title>(?:<!\[CDATA\[)?([^\]<]+)/);
		const title = titleMatch?.[1]?.trim() ?? "";

		const authorMatch = xml.match(/<author>[\s\S]*?<name>([^<]+)<\/name>/);
		const author = authorMatch?.[1]?.trim() ?? "";

		let finalCoverUrl = "";
		if (hasCover) {
			// Remove size suffix to get full-resolution image
			finalCoverUrl = coverUrl.replace(/\._S[XY]\d+_/, "");
		} else {
			// API returned nophoto — try scraping og:image from the HTML page
			finalCoverUrl = await scrapeOgImage(bookId);
		}

		return {
			id: bookId,
			title,
			author,
			coverUrl: finalCoverUrl,
		};
	} catch {
		return null;
	}
}

async function scrapeOgImage(bookId: string): Promise<string> {
	const url = `${GOODREADS_URL}/book/show/${bookId}`;
	try {
		const response = await requestUrl({ url, method: "GET" });
		const ogMatch = response.text.match(
			/<meta\s+property="og:image"\s+content="([^"]+)"/
		);
		return ogMatch?.[1] ?? "";
	} catch {
		return "";
	}
}

export async function getBookIdByIsbn(
	isbn: string
): Promise<string | null> {
	const url = `${GOODREADS_URL}/book/isbn_to_id?isbn=${isbn}&key=${CONSUMER_KEY}`;
	try {
		const response = await requestUrl({ url, method: "GET" });
		const text = response.text.trim();
		if (text && text !== "No book with that ISBN") {
			return text;
		}
	} catch {
		// 404 or other error
	}
	return null;
}
