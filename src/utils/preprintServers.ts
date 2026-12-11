import type { CrossRefWork } from "@/shared/core/types";
import { normalizeDoi, parseDoiFromExtra } from "@/utils/itemSearchQuery";

interface PreprintServer {
  name: string;
  /** Matches a normalized DOI minted by this server. */
  doi?: RegExp;
  /** Matches the server's name or host in item text (URL, repository, venue). */
  signal: RegExp;
}

/**
 * Preprint servers, most specific first: PsyArXiv and SocArXiv must win over
 * arXiv, whose pattern needs a word boundary so "psyarxiv" does not match it.
 */
const PREPRINT_SERVERS: PreprintServer[] = [
  { name: "PsyArXiv", doi: /^10\.31234\//i, signal: /psyarxiv/i },
  { name: "SocArXiv", doi: /^10\.31235\//i, signal: /socarxiv/i },
  { name: "arXiv", doi: /^10\.48550\/arxiv\./i, signal: /\barxiv\b/i },
  { name: "bioRxiv", signal: /biorxiv/i },
  { name: "medRxiv", signal: /medrxiv/i },
  { name: "ChemRxiv", doi: /^10\.26434\//i, signal: /chemrxiv/i },
  { name: "SSRN", doi: /^10\.2139\/ssrn\./i, signal: /\bssrn\b/i },
  {
    name: "Research Square",
    doi: /^10\.21203\/rs\./i,
    signal: /research\s*square/i,
  },
  {
    name: "Preprints.org",
    doi: /^10\.20944\/preprints/i,
    signal: /preprints\.org/i,
  },
  {
    name: "OSF Preprints",
    doi: /^10\.31219\//i,
    signal: /osf\.io\/preprints|\bosf preprints\b/i,
  },
];

/**
 * bioRxiv and medRxiv share the 10.1101 prefix with Cold Spring Harbor
 * journals (10.1101/gr.…, 10.1101/gad.…). Only the preprints use bare
 * numeric suffixes such as 10.1101/2022.02.04.478858 or 10.1101/123456.
 */
const BIORXIV_MEDRXIV_DOI =
  /^10\.1101\/(?:\d{4}\.\d{2}\.\d{2}\.)?\d{6,}(?:v\d+)?$/i;

/** True when the DOI was minted by a known preprint server. */
export function isPreprintServerDoi(doi: string): boolean {
  const clean = normalizeDoi(doi);
  return (
    BIORXIV_MEDRXIV_DOI.test(clean) ||
    PREPRINT_SERVERS.some((server) => server.doi?.test(clean))
  );
}

/** Name of the preprint server mentioned in free text, such as a venue. */
export function findPreprintServerName(text: string): string | undefined {
  return PREPRINT_SERVERS.find((server) => server.signal.test(text))?.name;
}

/**
 * The item's own preprint DOI, from the DOI field or Extra, when it has one.
 */
export function getPreprintDoiForItem(
  item: Pick<Zotero.Item, "getField">,
): string | undefined {
  const candidates = [
    String(item.getField("DOI") ?? ""),
    parseDoiFromExtra(String(item.getField("extra") ?? "")) ?? "",
  ];
  return candidates
    .map((doi) => normalizeDoi(doi))
    .find((doi) => doi && isPreprintServerDoi(doi));
}

/**
 * Identify the preprint server behind an item. Returns null when nothing marks
 * the item as a preprint. `name` is undefined when the server is known only
 * from a DOI shared by several servers (bioRxiv and medRxiv).
 */
export function detectPreprintServer(
  item: Zotero.Item,
): { name: string | undefined } | null {
  const text = ["publicationTitle", "repository", "url", "extra", "title"]
    .map((field) => String(item.getField(field) ?? ""))
    .join(" ");
  const named = findPreprintServerName(text);
  if (named) {
    return { name: named };
  }

  const doi = getPreprintDoiForItem(item);
  if (doi) {
    return {
      name: PREPRINT_SERVERS.find((server) => server.doi?.test(doi))?.name,
    };
  }

  if (Zotero.ItemTypes.getName(item.itemTypeID) === "preprint") {
    const repository = String(item.getField("repository") ?? "").trim();
    return { name: repository || undefined };
  }

  return null;
}

/** True when a CrossRef record is a preprint rather than a published version. */
export function isPreprintCrossRefWork(work: CrossRefWork): boolean {
  if ((work.type ?? "").toLowerCase() === "posted-content") {
    return true;
  }
  if (work.DOI && isPreprintServerDoi(work.DOI)) {
    return true;
  }
  const container = work["container-title"]?.[0] ?? "";
  return Boolean(container && findPreprintServerName(container));
}

/** DOIs CrossRef lists as published versions of this preprint record. */
export function getPublishedDoisFromCrossRefWork(work: CrossRefWork): string[] {
  return (work.relation?.["is-preprint-of"] ?? [])
    .filter((rel) => rel["id-type"]?.toLowerCase() === "doi" && rel.id)
    .map((rel) => normalizeDoi(rel.id));
}
