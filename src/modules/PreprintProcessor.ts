import { CrossRefAPI } from "@/features/metadata/apis/CrossRefAPI";
import { SemanticScholarAPI } from "@/features/metadata/apis/SemanticScholarAPI";
import { FileFinder } from "@/modules/FileFinder";
import {
  extractArxivIdFromItem,
  isArxivDoi,
  normalizeDoi,
} from "@/utils/itemSearchQuery";
import { extractYearFromDate, isAuthorCreator } from "@/utils/itemFields";
import { normalizeCrossRefCreators } from "@/utils/creatorMapping";
import { matchesPreferredLanguage } from "@/utils/locale";
import { isExactTitleMatch } from "@/utils/similarity";
import {
  detectPreprintServer,
  findPreprintServerName,
  getPreprintDoiForItem,
  getPublishedDoisFromCrossRefWork,
  isPreprintCrossRefWork,
  isPreprintServerDoi,
} from "@/utils/preprintServers";
import type {
  PreprintProcessResult,
  CrossRefWork,
  SearchQuery,
  SemanticScholarPaper,
} from "@/shared/core/types";

/**
 * Discover published versions of preprints (arXiv, bioRxiv, medRxiv, ChemRxiv,
 * SSRN, Research Square, and other servers) and normalize item metadata.
 */
export class PreprintProcessor {
  private crossRefAPI: CrossRefAPI;
  private semanticScholarAPI: SemanticScholarAPI;
  private fileFinder: FileFinder;

  constructor(
    crossRefAPI?: CrossRefAPI,
    semanticScholarAPI?: SemanticScholarAPI,
    fileFinder?: FileFinder,
  ) {
    this.crossRefAPI = crossRefAPI ?? new CrossRefAPI();
    this.semanticScholarAPI = semanticScholarAPI ?? new SemanticScholarAPI();
    this.fileFinder = fileFinder ?? new FileFinder();
  }

  /**
   * Process all selected library items (preprint pipeline).
   */
  async processSelectedItems(): Promise<string> {
    const pane = Zotero.getActiveZoteroPane();
    if (!pane) {
      return "No active Zotero window.";
    }

    const selected = pane.getSelectedItems().filter((i) => i.isRegularItem());
    if (selected.length === 0) {
      return "No items selected.";
    }

    const outcomes = await Promise.all(
      selected.map((item) => this.processPreprintItem(item)),
    );

    return this.formatBatchSummary(outcomes, selected.length);
  }

  /**
   * Run the preprint pipeline for one item.
   */
  async processPreprintItem(item: Zotero.Item): Promise<PreprintProcessResult> {
    try {
      if (!PreprintProcessor.isPreprintItem(item)) {
        return {
          processed: false,
          converted: false,
          foundPublished: false,
          outcome: "skipped_not_preprint",
        };
      }

      const publishedRef = await this.findPublishedVersion(item);
      if (publishedRef) {
        const currentType = Zotero.ItemTypes.getName(item.itemTypeID);
        const willChangeType = publishedRef.startsWith("VENUE:")
          ? currentType === "journalArticle"
          : currentType !== "journalArticle";
        const updated = await this.updateItemAsPublishedVersion(
          item,
          publishedRef,
        );
        if (updated) {
          const hasExistingPDF = await this.itemHasPDF(item);
          if (willChangeType || !hasExistingPDF) {
            await this.downloadPublishedVersion(item, publishedRef);
          } else {
            item.addTag("PDF Already Present", 1);
          }
          item.addTag("Updated to Published Version", 1);
          await item.saveTx();
          return {
            processed: true,
            converted: false,
            foundPublished: true,
            outcome: "updated_published",
          };
        }
        return {
          processed: false,
          converted: false,
          foundPublished: false,
          outcome: "failed_metadata",
        };
      }

      const typeName = Zotero.ItemTypes.getName(item.itemTypeID);
      if (typeName === "journalArticle") {
        await this.convertToPreprint(item);
        return {
          processed: true,
          converted: true,
          foundPublished: false,
          outcome: "converted_preprint",
        };
      }

      return {
        processed: true,
        converted: false,
        foundPublished: false,
        outcome: "unchanged",
      };
    } catch {
      item.addTag("Preprint Process Error", 1);
      return {
        processed: false,
        converted: false,
        foundPublished: false,
        outcome: "failed_exception",
      };
    }
  }

  /**
   * Resolve a published DOI or Semantic-Scholar-style venue string.
   */
  async findPublishedVersion(item: Zotero.Item): Promise<string | null> {
    const title = (item.getField("title") as string)?.trim();
    if (!title) {
      return null;
    }

    const preprintDoi = getPreprintDoiForItem(item);
    // arXiv DOIs live in DataCite, which has no CrossRef relation to follow.
    if (preprintDoi && !isArxivDoi(preprintDoi)) {
      const linked = await this.findLinkedPublishedDoi(preprintDoi);
      if (linked) {
        return linked;
      }
    }

    const arxivId = PreprintProcessor.extractArxivId(item);
    if (arxivId) {
      const byArxiv = await this.searchCrossRefByArxivId(arxivId, title);
      if (byArxiv) {
        return byArxiv;
      }
    }

    const byCrossRef = await this.searchCrossRefForPublishedVersion(item);
    if (byCrossRef) {
      return byCrossRef;
    }

    return this.searchSemanticScholarForPublishedVersion(item);
  }

  static isPreprintItem(item: Zotero.Item): boolean {
    try {
      return detectPreprintServer(item) !== null;
    } catch {
      return false;
    }
  }

  static extractArxivId(item: Zotero.Item): string | null {
    return extractArxivIdFromItem(item);
  }

  /**
   * Follow the preprint server's own "is-preprint-of" link in CrossRef.
   */
  private async findLinkedPublishedDoi(
    preprintDoi: string,
  ): Promise<string | null> {
    const work = await this.crossRefAPI.getCrossRefWorkMessage(preprintDoi);
    if (!work) {
      return null;
    }
    return (
      getPublishedDoisFromCrossRefWork(work).find(
        (doi) => !isPreprintServerDoi(doi),
      ) ?? null
    );
  }

  private async searchCrossRefByArxivId(
    arxivId: string,
    itemTitle: string,
  ): Promise<string | null> {
    const works = await this.crossRefAPI.fetchWorksByArxivId(arxivId);
    return this.pickCrossRefPublishedDOI(works, itemTitle);
  }

  private async searchCrossRefForPublishedVersion(
    item: Zotero.Item,
  ): Promise<string | null> {
    const query = PreprintProcessor.buildItemSearchQuery(item);
    if (!query.title) {
      return null;
    }

    const works = await this.crossRefAPI.fetchWorksByQuery(query);
    return this.pickCrossRefPublishedDOI(works, query.title);
  }

  private pickCrossRefPublishedDOI(
    works: CrossRefWork[],
    itemTitle: string,
  ): string | null {
    for (const work of works) {
      if (!work.DOI || isPreprintCrossRefWork(work)) {
        continue;
      }

      if (!matchesPreferredLanguage(work.language)) {
        continue;
      }

      if (!PreprintProcessor.hasExactCrossRefTitleMatch(work, itemTitle)) {
        continue;
      }

      return work.DOI;
    }

    return null;
  }

  private async searchSemanticScholarForPublishedVersion(
    item: Zotero.Item,
  ): Promise<string | null> {
    const title = (item.getField("title") as string)?.trim();
    if (!title) {
      return null;
    }

    const exact = await this.searchSemanticScholarExactPublished(title);
    if (exact) {
      return exact;
    }

    return this.searchSemanticScholarRelaxedPublished(title);
  }

  private async searchSemanticScholarExactPublished(
    title: string,
  ): Promise<string | null> {
    const quoted = `"${title.replace(/"/g, "")}"`;
    const papers = await this.semanticScholarAPI.searchPapersWithExternalIds(
      quoted,
      10,
    );
    return this.pickPublishedFromPapers(papers, title);
  }

  private async searchSemanticScholarRelaxedPublished(
    title: string,
  ): Promise<string | null> {
    const cleaned = PreprintProcessor.cleanTitleForRelaxedSearch(title);
    const papers = await this.semanticScholarAPI.searchPapersWithExternalIds(
      cleaned,
      15,
    );
    return this.pickPublishedFromPapers(papers, title);
  }

  private pickPublishedFromPapers(
    papers: SemanticScholarPaper[],
    itemTitle: string,
  ): string | null {
    for (const paper of papers) {
      if (paper.venue && findPreprintServerName(paper.venue)) {
        continue;
      }

      if (!isExactTitleMatch(itemTitle, paper.title ?? "")) {
        continue;
      }

      const doi =
        paper.doi ||
        (paper.externalIds?.DOI ? String(paper.externalIds.DOI) : null);
      if (doi) {
        if (isPreprintServerDoi(doi)) {
          continue;
        }
        return doi;
      }

      if (paper.venue) {
        return `VENUE:${paper.venue}|TITLE:${paper.title}`;
      }
    }
    return null;
  }

  private static cleanTitleForRelaxedSearch(title: string): string {
    return title
      .replace(/[^\w\s:]/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .substring(0, 200);
  }

  private static getCrossRefCandidateTitles(work: CrossRefWork): string[] {
    const titles = [work["original-title"]?.[0], work.title?.[0]]
      .map((title) => title?.trim())
      .filter((title): title is string => Boolean(title));

    return [...new Set(titles)];
  }

  private static hasExactCrossRefTitleMatch(
    work: CrossRefWork,
    itemTitle: string,
  ): boolean {
    const candidateTitles = PreprintProcessor.getCrossRefCandidateTitles(work);
    return candidateTitles.some((title) => isExactTitleMatch(itemTitle, title));
  }

  private static getPreferredCrossRefTitle(work: CrossRefWork): string | null {
    const originalTitle = work["original-title"]?.[0]?.trim();
    if (originalTitle) {
      return originalTitle;
    }

    const title = work.title?.[0]?.trim();
    return title || null;
  }

  private static buildItemSearchQuery(item: Zotero.Item): SearchQuery {
    const query: SearchQuery = {};
    const title = (item.getField("title") as string)?.trim();
    if (title) {
      query.title = title;
    }

    const creators = item.getCreators();
    const authors = creators
      .filter((c) => c.creatorType === "author")
      .map((c) => `${c.firstName || ""} ${c.lastName || ""}`.trim())
      .filter((n) => n.length > 0);
    if (authors.length > 0) {
      query.authors = authors;
    }

    const date = item.getField("date") as string | undefined;
    if (date) {
      const year = extractYearFromDate(date);
      if (year !== undefined) {
        query.year = year;
      }
    }

    return query;
  }

  private static isConferenceVenueName(venue: string): boolean {
    const v = venue.toUpperCase();
    if (/\bPROCEEDINGS\b/.test(v)) {
      return true;
    }
    const markers = [
      "ICML",
      "ICLR",
      "NEURIPS",
      "CVPR",
      "ICCV",
      "ECCV",
      "ACL",
      "EMNLP",
      "AAAI",
      "IJCAI",
    ];
    return markers.some((m) => v.includes(m));
  }

  /**
   * Apply published metadata: DOI string or VENUE:…|TITLE:… from Semantic Scholar.
   * @returns whether the item was updated
   */
  async updateItemAsPublishedVersion(
    item: Zotero.Item,
    publishedInfo: string,
  ): Promise<boolean> {
    const venueFormat = publishedInfo.match(/^VENUE:([^|]+)\|TITLE:(.+)$/);
    if (venueFormat) {
      const venue = venueFormat[1].trim();
      if (PreprintProcessor.isConferenceVenueName(venue)) {
        item.setType(Zotero.ItemTypes.getID("conferencePaper"));
        item.setField("proceedingsTitle", venue);
        item.setField("publicationTitle", "");
      } else {
        item.setType(Zotero.ItemTypes.getID("journalArticle"));
        item.setField("publicationTitle", venue);
      }
      item.setField("repository", "");
      await item.saveTx();
      await this.updateAttachmentsForPublishedVersion(item);
      return true;
    }

    const doi = publishedInfo.trim();
    const work = await this.crossRefAPI.getCrossRefWorkMessage(doi);
    if (!work) {
      return false;
    }

    if (!matchesPreferredLanguage(work.language)) {
      return false;
    }

    item.setField("DOI", normalizeDoi(work.DOI).toLowerCase());
    item.setField("repository", "");

    const title = PreprintProcessor.getPreferredCrossRefTitle(work);
    if (title) {
      item.setField("title", title);
    }

    const year = work.published?.["date-parts"]?.[0]?.[0];
    if (year) {
      item.setField("date", String(year));
    }

    const workType = (work.type ?? "").toLowerCase();
    if (workType === "proceedings-article") {
      item.setType(Zotero.ItemTypes.getID("conferencePaper"));
      const proc = work["container-title"]?.[0];
      if (proc) {
        item.setField("proceedingsTitle", proc);
      }
      item.setField("publicationTitle", "");
    } else {
      item.setType(Zotero.ItemTypes.getID("journalArticle"));
      const journal = work["container-title"]?.[0];
      if (journal) {
        item.setField("publicationTitle", journal);
      }
    }

    if (work.volume) {
      item.setField("volume", work.volume);
    }
    if (work.issue) {
      item.setField("issue", work.issue);
    }
    if (work.page) {
      item.setField("pages", work.page);
    }

    PreprintProcessor.applyAuthorsFromCrossRef(item, work);
    await item.saveTx();
    await this.updateAttachmentsForPublishedVersion(item);
    return true;
  }

  private static applyAuthorsFromCrossRef(
    item: Zotero.Item,
    work: CrossRefWork,
  ): void {
    if (!work.author || work.author.length === 0) {
      return;
    }

    const newAuthors = normalizeCrossRefCreators(work.author);
    if (newAuthors.length === 0) {
      return;
    }

    const existing = item.getCreators();
    const nonAuthors = existing.filter((creator) => !isAuthorCreator(creator));
    item.setCreators([...newAuthors, ...nonAuthors]);
  }

  private async updateAttachmentsForPublishedVersion(
    item: Zotero.Item,
  ): Promise<void> {
    const attachmentIds = item.getAttachments();
    for (const attachmentID of attachmentIds) {
      const attachment = Zotero.Items.get(attachmentID);
      if (!attachment) {
        continue;
      }

      const currentTitle = String(attachment.getField("title") ?? "").trim();
      if (!currentTitle) {
        continue;
      }

      const nextTitle = currentTitle
        .replace(/\s*\(preprint\)/gi, "")
        .replace(/\s*\(arxiv\)/gi, "")
        .replace(/\s*preprint\s*/gi, " ")
        .replace(/\s+/g, " ")
        .trim();

      if (nextTitle !== currentTitle) {
        attachment.setField("title", nextTitle);
        await attachment.saveTx();
      }
    }
  }

  async convertToPreprint(item: Zotero.Item): Promise<void> {
    const preprintId = Zotero.ItemTypes.getID("preprint");
    item.setType(preprintId);

    const repo = String(item.getField("repository") ?? "").trim();
    const server = detectPreprintServer(item)?.name;
    if (!repo && server) {
      item.setField("repository", server);
    }

    item.setField("publicationTitle", "");
    item.addTag("Converted to Preprint", 1);
    await item.saveTx();
  }

  async itemHasPDF(item: Zotero.Item): Promise<boolean> {
    return this.fileFinder.itemHasPDF(item);
  }

  async downloadPublishedVersion(
    item: Zotero.Item,
    publishedInfo: string,
  ): Promise<void> {
    try {
      if (await this.itemHasPDF(item)) {
        item.addTag("Already Has PDF", 1);
        await item.saveTx();
        return;
      }

      if (publishedInfo.startsWith("VENUE:")) {
        const arxivPdf = await this.fileFinder.findArxivPDF(item);
        if (arxivPdf) {
          const downloaded = await this.fileFinder.downloadFileForItem(
            item,
            arxivPdf,
            "Conference Paper (arXiv)",
          );
          item.addTag(
            downloaded
              ? "Conference PDF Downloaded"
              : "Conference PDF Download Failed",
            1,
          );
        } else {
          item.addTag("No Conference PDF Found", 1);
        }
        await item.saveTx();
        return;
      }

      const fileInfo = await this.fileFinder.findFileForItem(item);
      if (fileInfo.url && fileInfo.source) {
        const downloaded = await this.fileFinder.downloadFileForItem(
          item,
          fileInfo.url,
          `Published Version (${fileInfo.source})`,
        );
        item.addTag(
          downloaded
            ? "Published PDF Downloaded"
            : "Published PDF Download Failed",
          1,
        );
      } else {
        item.addTag("No Published PDF Found", 1);
      }
      await item.saveTx();
    } catch {
      item.addTag("Published PDF Error", 1);
      await item.saveTx();
    }
  }

  private formatBatchSummary(
    outcomes: PreprintProcessResult[],
    total: number,
  ): string {
    const published = outcomes.filter(
      (o) => o.outcome === "updated_published",
    ).length;
    const preprint = outcomes.filter(
      (o) => o.outcome === "converted_preprint",
    ).length;
    const skipped = outcomes.filter(
      (o) => o.outcome === "skipped_not_preprint",
    ).length;
    const failed = outcomes.filter(
      (o) =>
        o.outcome === "failed_metadata" || o.outcome === "failed_exception",
    ).length;
    const unchanged = outcomes.filter((o) => o.outcome === "unchanged").length;

    const successCount = published + preprint + unchanged;
    const successRate =
      outcomes.length > 0
        ? Math.round((successCount / outcomes.length) * 100)
        : 0;

    const parts: string[] = [];
    if (published > 0) {
      parts.push(
        `• ${published} ${published === 1 ? "item" : "items"} updated to published metadata`,
      );
    }
    if (preprint > 0) {
      parts.push(
        `• ${preprint} ${preprint === 1 ? "item" : "items"} converted to preprint`,
      );
    }
    if (skipped > 0) {
      parts.push(`• ${skipped} not a preprint (left unchanged)`);
    }
    if (failed > 0) {
      parts.push(
        `• ${failed} could not be completed (see Preprint Process Error tag if applicable)`,
      );
    }

    if (unchanged > 0 && published === 0 && preprint === 0 && failed === 0) {
      parts.push(
        `• ${unchanged} preprint ${unchanged === 1 ? "item" : "items"} left as-is (already non-journal or no published match)`,
      );
    }

    if (parts.length === 0) {
      return `📊 Finished — ${total} item(s) checked. • Success rate: ${successRate}%\n\nNo changes applied.`;
    }

    return [
      `📊 Finished — ${total} item(s) checked. • Success rate: ${successRate}%`,
      ...parts,
    ].join("\n");
  }
}
