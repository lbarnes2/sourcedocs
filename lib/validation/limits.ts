/** Approximate guardrails for request bodies and CSV payloads (DoS / memory). */

export const MAX_CSV_TEXT_CHARS = 15_000_000;

export const MAX_GENERATION_GUESTS = 10_000;

export const MAX_PROJECT_GUESTS = MAX_GENERATION_GUESTS;

export const MAX_DATA_URL_CHARS = 25_000_000;

export const MAX_EVENT_NAME_CHARS = 500;

/** Venue line + date line on signage PDFs. */
export const MAX_SIGNAGE_VENUE_LABEL_CHARS = 200;
export const MAX_SIGNAGE_EVENT_DATE_CHARS = 120;
/** Free-text message saved on a venue profile sign slot (e.g. "Please use the left hand entrance"). */
export const MAX_SIGNAGE_MESSAGE_CHARS = 300;

/** Total signs (PDF pages) a venue pack may produce in one request. */
export const MAX_SIGNAGE_PAGES_PER_REQUEST = 1000;

export const MAX_STOCK_NAME_CHARS = 2000;

/** Floorplan grid dimensions (rows × columns). */
export const MAX_FLOORPLAN_GRID = 24;

/** Buffet menu generator */
export const MAX_BUFFET_MENU_ITEMS = 200;
export const MAX_BUFFET_CATEGORY_TITLE_CHARS = 120;
export const MAX_BUFFET_ITEM_TITLE_CHARS = 500;
export const MAX_BUFFET_SAVED_NAME_CHARS = 200;
export const MAX_BUFFET_CATEGORIES = 50;
export const MAX_BUFFET_ALLERGEN_STATEMENT_CHARS = 1500;
/** Guest note under a dish on the allergen matrix, e.g. "barley malt extract in the gravy". */
export const MAX_BUFFET_ALLERGEN_NOTE_CHARS = 120;

/** General (non-event) signs. */
export const MAX_GENERAL_SIGN_HEADING_CHARS = 120;
export const MAX_GENERAL_SIGN_SYMBOLS = 3;
/** Room for a full disclaimer paragraph (e.g. a photography notice). */
export const MAX_GENERAL_SIGN_BODY_CHARS = 800;
export const MAX_GENERAL_SIGN_TEMPLATES = 100;
export const MAX_GENERAL_SIGN_TEMPLATE_LABEL_CHARS = 60;
/** Wi-Fi SSIDs are at most 32 bytes and WPA passphrases 63 characters; leave headroom for odd encodings. */
export const MAX_WIFI_FIELD_CHARS = 128;

/** Bar menus: product bank and saved menus. */
export const MAX_BAR_PRODUCTS = 1000;
export const MAX_BAR_CATEGORIES = 60;
export const MAX_BAR_TIERS = 20;
/** Portions per category; more columns than this won't fit across an A4 page. */
export const MAX_BAR_PORTIONS = 5;
export const MAX_BAR_NAME_CHARS = 120;
export const MAX_BAR_PORTION_LABEL_CHARS = 24;
/** Highest price accepted, in pence (£9,999.99). */
export const MAX_BAR_PRICE_PENCE = 999_999;
export const MAX_BAR_SAVED_NAME_CHARS = 200;
export const MAX_BAR_HEADING_CHARS = 80;
export const MAX_BAR_FOOTER_NOTE_CHARS = 300;

/** Events. */
export const MAX_EVENT_RECORD_NAME_CHARS = 200;
export const MAX_EVENT_NUMBER_CHARS = 60;
export const MAX_EVENT_LINKS = 200;
export const MAX_RUNNING_ORDER_ITEMS = 200;
export const MAX_TEAM_MEMBERS = 50;
export const MAX_FUNCTION_SHEET_NOTE_CHARS = 10_000;
