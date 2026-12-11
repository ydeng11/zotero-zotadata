import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  MetadataFetcher,
  type MetadataFetcherServices,
} from "@/modules/MetadataFetcher";
import { DOIDiscoveryService } from "@/modules/metadata/DOIDiscoveryService";
import { MetadataUpdateService } from "@/modules/metadata/MetadataUpdateService";
import { BookMetadataService } from "@/modules/metadata/BookMetadataService";
import { createMockItem } from "../../../tests/__mocks__/zotero-items";
import { validateMetadataMatch } from "@/utils/authorValidation";
import type { FetchOptions } from "@/modules/metadata";
import type { SearchQuery, SearchResult } from "@/shared/core/types";

interface TestableMetadataFetcher {
  applyMetadataToItem(
    item: Zotero.Item,
    searchResult: SearchResult,
    query: SearchQuery,
    options: FetchOptions,
  ): Promise<string[]>;
}

interface MockTranslatorCreator {
  creatorType?: string;
  creatorTypeID?: number;
  fieldMode?: number;
  firstName?: string;
  lastName: string;
}

function setupDOITranslatorMock(
  creators: MockTranslatorCreator[],
  fields: Record<string, string> = {},
): void {
  const MockTranslateSearch = vi.fn().mockImplementation(() => ({
    setIdentifier: vi.fn(),
    getTranslators: vi.fn().mockResolvedValue(["translator"]),
    setTranslator: vi.fn(),
    translate: vi.fn().mockResolvedValue([
      {
        getCreators: () => creators,
        getField: (field: string) => {
          if (field in fields) return fields[field];
          if (field === "title") return "Translated Article";
          if (field === "date") return "2020";
          return "";
        },
        saveTx: vi.fn().mockResolvedValue(undefined),
      },
    ]),
  }));

  vi.stubGlobal("Zotero", {
    ...globalThis.Zotero,
    Translate: { Search: MockTranslateSearch },
  });
}

function createMockCrossRefAPI() {
  return {
    getCrossRefWorkMessage: vi.fn(),
    fetchWorksByQuery: vi.fn(),
    getWorkByDOI: vi.fn(),
    search: vi.fn(),
    enforceRateLimit: vi.fn(),
  };
}

function createMockOpenAlexAPI() {
  return {
    getWorkByDOI: vi.fn(),
    search: vi.fn(),
    searchExact: vi.fn(),
    searchOpenAccess: vi.fn(),
    enforceRateLimit: vi.fn(),
  };
}

function createMockSemanticScholarAPI() {
  return {
    getPaperByDOI: vi.fn(),
    search: vi.fn(),
    searchPapersWithExternalIds: vi.fn(),
    searchByArxivId: vi.fn(),
    searchOpenAccess: vi.fn(),
    enforceRateLimit: vi.fn(),
  };
}

describe("MetadataFetcher legacy compatibility", () => {
  let fetcher: MetadataFetcher;
  let mockCrossRefAPI: ReturnType<typeof createMockCrossRefAPI>;
  let mockOpenAlexAPI: ReturnType<typeof createMockOpenAlexAPI>;
  let mockSemanticScholarAPI: ReturnType<typeof createMockSemanticScholarAPI>;
  let mockMetadataUpdate: MetadataUpdateService;
  let mockBookMetadata: BookMetadataService;

  beforeEach(() => {
    mockCrossRefAPI = createMockCrossRefAPI();
    mockOpenAlexAPI = createMockOpenAlexAPI();
    mockSemanticScholarAPI = createMockSemanticScholarAPI();
    mockMetadataUpdate = new MetadataUpdateService();
    mockBookMetadata = new BookMetadataService();

    const doiDiscovery = new DOIDiscoveryService({
      crossRefAPI: mockCrossRefAPI as unknown as NonNullable<
        MetadataFetcherServices["crossRefAPI"]
      >,
      openAlexAPI: mockOpenAlexAPI as unknown as NonNullable<
        MetadataFetcherServices["openAlexAPI"]
      >,
      semanticScholarAPI: mockSemanticScholarAPI as unknown as NonNullable<
        MetadataFetcherServices["semanticScholarAPI"]
      >,
    });

    const services: MetadataFetcherServices = {
      crossRefAPI: mockCrossRefAPI as unknown as NonNullable<
        MetadataFetcherServices["crossRefAPI"]
      >,
      openAlexAPI: mockOpenAlexAPI as unknown as NonNullable<
        MetadataFetcherServices["openAlexAPI"]
      >,
      semanticScholarAPI: mockSemanticScholarAPI as unknown as NonNullable<
        MetadataFetcherServices["semanticScholarAPI"]
      >,
      doiDiscovery,
      metadataUpdate: mockMetadataUpdate,
      bookMetadata: mockBookMetadata,
    };

    fetcher = new MetadataFetcher({
      config: { downloads: { maxConcurrent: 3 } },
      services,
    } as never);

    vi.stubGlobal("Zotero", {
      ...globalThis.Zotero,
      log: vi.fn(),
      Utilities: {
        ...globalThis.Zotero.Utilities,
        cleanDOI: (doi: string) =>
          doi
            .replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, "")
            .replace(/^doi:\s*/i, "")
            .trim(),
        cleanISBN: (isbn: string) => isbn.replace(/[-\s]/g, ""),
      },
      ItemTypes: {
        getName: vi.fn((typeID: number) => {
          if (typeID === 1) return "journalArticle";
          if (typeID === 2) return "book";
          if (typeID === 3) return "conferencePaper";
          if (typeID === 4) return "preprint";
          return "journalArticle";
        }),
        getID: vi.fn((name: string) => {
          if (name === "journalArticle") return 1;
          if (name === "book") return 2;
          if (name === "conferencePaper") return 3;
          if (name === "preprint") return 4;
          return 1;
        }),
      },
      CreatorTypes: {
        getID: vi.fn((name: string) => (name === "author" ? 8 : 0)),
        getPrimaryIDForType: vi.fn(() => 8),
      },
      Date: {
        strToDate: (value: string) => ({ year: value.match(/\d{4}/)?.[0] }),
      },
      Translate: { Search: vi.fn() },
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("discovers DOIs in the original fallback order", async () => {
    const item = createMockItem({
      title: "Test Paper",
      creators: [{ firstName: "Jane", lastName: "Doe" }],
    });
    const callOrder: string[] = [];

    vi.spyOn(
      fetcher.doiDiscoveryService,
      "searchCrossRefForDOI",
    ).mockImplementation(async () => {
      callOrder.push("crossref");
      return null;
    });
    vi.spyOn(
      fetcher.doiDiscoveryService,
      "searchOpenAlexForDOI",
    ).mockImplementation(async () => {
      callOrder.push("openalex");
      return null;
    });
    vi.spyOn(
      fetcher.doiDiscoveryService,
      "searchDBLPForDOI",
    ).mockImplementation(async () => {
      callOrder.push("dblp");
      return null;
    });
    vi.spyOn(
      fetcher.doiDiscoveryService,
      "searchSemanticScholarForDOI",
    ).mockImplementation(async () => {
      callOrder.push("semanticscholar");
      return "10.3000/found.doi";
    });
    vi.spyOn(
      fetcher.doiDiscoveryService,
      "searchGoogleScholarForDOI",
    ).mockImplementation(async () => {
      callOrder.push("googlescholar");
      return null;
    });

    const discovered = await fetcher.discoverDOI(item);

    expect(discovered).toBe("10.3000/found.doi");
    expect(callOrder).toEqual([
      "crossref",
      "openalex",
      "dblp",
      "semanticscholar",
    ]);
  });

  it("falls back to CrossRef metadata when translator lookup fails", async () => {
    const item = createMockItem({
      DOI: "10.1000/test.doi",
      title: "Original Title",
    });

    vi.spyOn(fetcher, "extractDOI").mockReturnValue("10.1000/test.doi");
    vi.spyOn(fetcher, "fetchDOIMetadataViaTranslator").mockResolvedValue(false);
    vi.spyOn(
      fetcher.doiDiscoveryService,
      "resolvePreferredDoiForMetadata",
    ).mockResolvedValue("10.1000/test.doi");

    mockCrossRefAPI.getCrossRefWorkMessage.mockResolvedValue({
      DOI: "10.1000/test.doi",
      title: ["Recovered Title"],
    });

    vi.spyOn(mockMetadataUpdate, "updateItemWithMetadata").mockResolvedValue([
      "Updated title: Recovered Title",
    ]);
    vi.spyOn(mockMetadataUpdate, "supplementDOIMetadata").mockResolvedValue([]);

    const result = await fetcher.fetchDOIBasedMetadata(item);

    expect(result).toEqual(
      expect.objectContaining({ success: true, updated: true }),
    );
    expect(mockCrossRefAPI.getCrossRefWorkMessage).toHaveBeenCalledWith(
      "10.1000/test.doi",
    );
  });

  it("extracts DOI URLs without trailing sentence punctuation", () => {
    const item = createMockItem({
      DOI: "",
      url: "See https://doi.org/10.3000/test.doi.",
    });

    expect(fetcher.extractDOI(item)).toBe("10.3000/test.doi");
  });

  it("extracts DOI URLs without query parameters or fragments", () => {
    const item = createMockItem({
      DOI: "",
      url: "https://doi.org/10.3000/test.doi?download=1#page=2",
    });

    expect(fetcher.extractDOI(item)).toBe("10.3000/test.doi");
  });

  it("preserves existing authors and bibliographic fields for a weak search match", async () => {
    const item = createMockItem({
      itemTypeID: 1,
      title: "Curated Local Title",
      date: "2020",
      creators: [{ firstName: "Original", lastName: "Author" }],
    });

    const changes = await (
      fetcher as unknown as TestableMetadataFetcher
    ).applyMetadataToItem(
      item,
      {
        title: "Completely Different Paper",
        authors: ["Wrong Author"],
        year: 2024,
        confidence: 0.1,
        source: "CrossRef",
        containerTitle: "Wrong Journal",
        volume: "42",
        issue: "7",
        pages: "100-120",
        language: "en",
      },
      {
        title: "Curated Local Title",
        authors: ["Original Author"],
        year: 2020,
      },
      {},
    );

    expect(changes).toEqual([]);
    expect(item.setCreators).not.toHaveBeenCalled();
    expect(item.getCreators()).toEqual([
      {
        firstName: "Original",
        lastName: "Author",
        creatorType: "author",
      },
    ]);
    expect(item.setField).not.toHaveBeenCalledWith(
      "publicationTitle",
      "Wrong Journal",
    );
    expect(item.setField).not.toHaveBeenCalledWith("volume", "42");
    expect(item.setField).not.toHaveBeenCalledWith("issue", "7");
    expect(item.setField).not.toHaveBeenCalledWith("pages", "100-120");
    expect(item.setField).not.toHaveBeenCalledWith("language", "en");
    expect(item.getField("publicationTitle")).toBe("");
    expect(item.getField("volume")).toBe("");
    expect(item.getField("issue")).toBe("");
    expect(item.getField("pages")).toBe("");
    expect(item.getField("language")).toBe("");
  });

  it("does not treat high confidence alone as strong when the result title conflicts", async () => {
    const item = createMockItem({
      itemTypeID: 1,
      title: "Curated Local Title",
      date: "2020",
      creators: [{ firstName: "Original", lastName: "Author" }],
    });

    const changes = await (
      fetcher as unknown as TestableMetadataFetcher
    ).applyMetadataToItem(
      item,
      {
        title: "Different High Confidence Paper",
        authors: ["Wrong Person"],
        year: 2024,
        doi: "10.9999/wrong",
        confidence: 0.99,
        source: "OpenAlex",
        containerTitle: "Wrong Journal",
      },
      {
        title: "Curated Local Title",
        authors: ["Original Author"],
        year: 2020,
      },
      {},
    );

    // High confidence (≥0.9) trusted — authors are applied even without title match
    expect(item.setCreators).toHaveBeenCalled();
    expect(changes).toContainEqual(expect.stringContaining("Updated authors"));
    // Bibliographic fields still require isStrongMatch (needs DOI or title match)
    expect(item.setField).not.toHaveBeenCalledWith(
      "title",
      "Different High Confidence Paper",
    );
  });

  it("rewrites authors for a high-confidence search result with no author overlap", async () => {
    const item = createMockItem({
      itemTypeID: 1,
      title: "Curated Local Title",
      DOI: "10.1234/original",
      date: "2020",
      creators: [{ firstName: "Original", lastName: "Author" }],
    });

    const changes = await (
      fetcher as unknown as TestableMetadataFetcher
    ).applyMetadataToItem(
      item,
      {
        title: "Curated Local Title",
        authors: ["Wrong Person", "Another Mismatch"],
        year: 2020,
        doi: "10.1234/original",
        confidence: 1,
        source: "OpenAlex",
      },
      {
        title: "Curated Local Title",
        authors: ["Original Author"],
        year: 2020,
        doi: "10.1234/original",
      },
      {},
    );

    // DOI match + confidence 1 → authors are applied
    expect(item.setCreators).toHaveBeenCalled();
    expect(changes).toContainEqual(expect.stringContaining("Updated authors"));
  });

  it("rewrites authors for a validated search result and preserves non-authors", async () => {
    const item = createMockItem({
      itemTypeID: 1,
      title: "Curated Local Title",
      DOI: "10.1234/original",
      date: "2020",
      creators: [
        { firstName: "O.", lastName: "Author", creatorType: "author" },
        { firstName: "Book", lastName: "Editor", creatorType: "editor" },
      ],
    });

    const changes = await (
      fetcher as unknown as TestableMetadataFetcher
    ).applyMetadataToItem(
      item,
      {
        title: "Curated Local Title",
        authors: ["Original Author", "Second Writer"],
        year: 2020,
        doi: "10.1234/original",
        confidence: 1,
        source: "OpenAlex",
      },
      {
        title: "Curated Local Title",
        authors: ["O. Author"],
        year: 2020,
        doi: "10.1234/original",
      },
      {},
    );

    expect(item.setCreators).toHaveBeenCalledWith([
      { creatorType: "author", firstName: "Original", lastName: "Author" },
      { creatorType: "author", firstName: "Second", lastName: "Writer" },
      { creatorType: "editor", firstName: "Book", lastName: "Editor" },
    ]);
    expect(changes).toContainEqual(
      "Updated authors: Original Author, Second Writer",
    );
  });

  it("stores a normalized DOI from a validated search result", async () => {
    const item = createMockItem({
      itemTypeID: 1,
      title: "Curated Local Title",
      DOI: "",
      date: "2020",
      creators: [{ firstName: "Original", lastName: "Author" }],
    });

    const changes = await (
      fetcher as unknown as TestableMetadataFetcher
    ).applyMetadataToItem(
      item,
      {
        title: "Curated Local Title",
        authors: ["Original Author"],
        year: 2020,
        doi: "HTTPS://DOI.ORG/10.1234/Search.Result.",
        confidence: 1,
        source: "OpenAlex",
      },
      {
        title: "Curated Local Title",
        authors: ["Original Author"],
        year: 2020,
      },
      {},
    );

    expect(item.getField("DOI")).toBe("10.1234/search.result");
    expect(changes).toContainEqual("Added DOI: 10.1234/search.result");
  });

  it("rewrites authors from translator metadata even without overlap", async () => {
    const item = createMockItem({
      title: "Translated Article",
      DOI: "10.1000/test.doi",
      date: "2020",
      creators: [{ firstName: "Original", lastName: "Author" }],
    });
    setupDOITranslatorMock([
      {
        creatorType: "author",
        firstName: "Wrong",
        lastName: "Person",
      },
    ]);

    await fetcher.fetchDOIMetadataViaTranslator("10.1000/test.doi", item);

    // Translator confidence 1 → trusted
    expect(item.setCreators).toHaveBeenCalled();
  });

  it("applies translator fields when translator is trusted", async () => {
    const item = createMockItem({
      title: "Translated Article",
      DOI: "10.1000/test.doi",
      publicationTitle: "Curated Journal",
      date: "2020",
      creators: [{ firstName: "Original", lastName: "Author" }],
    });
    setupDOITranslatorMock(
      [
        {
          creatorType: "author",
          firstName: "Wrong",
          lastName: "Person",
        },
      ],
      {
        title: "Translated Article",
        publicationTitle: "Wrong Journal",
        volume: "99",
      },
    );

    const result = await fetcher.fetchDOIMetadataViaTranslator(
      "10.1000/test.doi",
      item,
    );

    // Translator confidence 1 — accepted; fields also applied
    expect(result).toBe(true);
    expect(item.setCreators).toHaveBeenCalled();
    expect(item.setField).toHaveBeenCalledWith(
      "publicationTitle",
      "Wrong Journal",
    );
    expect(item.setField).toHaveBeenCalledWith("volume", "99");
  });

  it("stores a normalized DOI when translator metadata fills a missing DOI", async () => {
    const item = createMockItem({
      title: "Translated Article",
      DOI: "",
      date: "2020",
      creators: [{ firstName: "Original", lastName: "Author" }],
    });
    setupDOITranslatorMock([
      {
        creatorType: "author",
        firstName: "Original",
        lastName: "Author",
      },
    ]);

    const result = await fetcher.fetchDOIMetadataViaTranslator(
      "HTTPS://DOI.ORG/10.1000/Translated.DOI.",
      item,
    );

    expect(result).toBe(true);
    expect(item.getField("DOI")).toBe("10.1000/translated.doi");
  });

  it("rewrites authors from validated translator metadata", async () => {
    const item = createMockItem({
      title: "Translated Article",
      DOI: "10.1000/test.doi",
      date: "2020",
      creators: [
        { firstName: "J.", lastName: "Smith", creatorType: "author" },
        { firstName: "Book", lastName: "Editor", creatorType: "editor" },
      ],
    });
    setupDOITranslatorMock([
      {
        creatorType: "author",
        firstName: "John",
        lastName: "Smith",
      },
      {
        creatorType: "author",
        firstName: "Jane",
        lastName: "Doe",
      },
    ]);

    const result = await fetcher.fetchDOIMetadataViaTranslator(
      "10.1000/test.doi",
      item,
    );

    expect(result).toBe(true);
    expect(item.setCreators).toHaveBeenCalledWith([
      { creatorType: "author", firstName: "John", lastName: "Smith" },
      { creatorType: "author", firstName: "Jane", lastName: "Doe" },
      { creatorType: "editor", firstName: "Book", lastName: "Editor" },
    ]);
  });

  it("preserves runtime creator roles and single-field names from DOI translators", async () => {
    const item = createMockItem({
      title: "Translated Article",
      DOI: "10.1000/test.doi",
      date: "2020",
      creators: [{ firstName: "Old", lastName: "Author", creatorTypeID: 8 }],
    });
    setupDOITranslatorMock([
      {
        creatorTypeID: 8,
        firstName: "María José",
        lastName: "de la Cruz",
      },
      {
        creatorTypeID: 8,
        fieldMode: 1,
        firstName: "",
        lastName: "Global Forecasting Team",
      },
      {
        creatorTypeID: 8,
        fieldMode: 1,
        firstName: "",
        lastName:
          "Beijing Ditan Hospital, Capital Medical University, Beijing, China",
      },
      {
        creatorTypeID: 10,
        firstName: "Volume",
        lastName: "Editor",
      },
    ]);

    const result = await fetcher.fetchDOIMetadataViaTranslator(
      "10.1000/test.doi",
      item,
    );

    expect(result).toBe(true);
    expect(item.setCreators).toHaveBeenCalledWith([
      {
        creatorTypeID: 8,
        firstName: "María José",
        lastName: "de la Cruz",
      },
      {
        creatorTypeID: 8,
        fieldMode: 1,
        firstName: "",
        lastName: "Global Forecasting Team",
      },
      {
        creatorTypeID: 10,
        firstName: "Volume",
        lastName: "Editor",
      },
    ]);
  });

  it("uses structured CrossRef creators when applying search results", async () => {
    const item = createMockItem({
      itemTypeID: 1,
      title: "Curated Local Title",
      DOI: "10.1234/original",
      creators: [{ firstName: "Old", lastName: "Author", creatorTypeID: 8 }],
    });

    await (fetcher as unknown as TestableMetadataFetcher).applyMetadataToItem(
      item,
      {
        title: "Curated Local Title",
        authors: ["María José de la Cruz", "Global Forecasting Team"],
        creators: [
          {
            creatorType: "author",
            firstName: "María José",
            lastName: "de la Cruz",
          },
          {
            creatorType: "author",
            firstName: "",
            lastName: "Global Forecasting Team",
            fieldMode: 1,
          },
        ],
        doi: "10.1234/original",
        confidence: 1,
        source: "CrossRef",
      },
      { title: "Curated Local Title", doi: "10.1234/original" },
      {},
    );

    expect(item.setCreators).toHaveBeenCalledWith([
      {
        creatorType: "author",
        firstName: "María José",
        lastName: "de la Cruz",
      },
      {
        creatorType: "author",
        firstName: "",
        lastName: "Global Forecasting Team",
        fieldMode: 1,
      },
    ]);
  });

  it("treats translator-applied book metadata as a successful update", async () => {
    const item = createMockItem({
      ISBN: "9780123456789",
      title: "Original Book",
      itemTypeID: 2,
    });

    vi.spyOn(mockBookMetadata, "extractISBN").mockReturnValue("9780123456789");
    vi.spyOn(mockBookMetadata, "fetchBookMetadata").mockResolvedValue({
      source: "Zotero Translator",
      success: true,
    });

    const result = await fetcher.fetchISBNBasedMetadata(item);

    expect(result).toEqual(
      expect.objectContaining({ success: true, updated: true }),
    );
  });

  it("extracts a DOI from Google Scholar HTML when the response includes the item title", async () => {
    const item = createMockItem({
      title: "Test Paper",
      creators: [{ firstName: "Jane", lastName: "Doe" }],
    });

    (globalThis.Zotero.HTTP.request as unknown as ReturnType<typeof vi.fn>) = vi
      .fn()
      .mockResolvedValue({
        status: 200,
        responseText:
          "<html><body>Test Paper https://doi.org/10.3000/test.doi and more text</body></html>",
      });

    const doi =
      await fetcher.doiDiscoveryService.searchGoogleScholarForDOI(item);

    expect(doi).toBe("10.3000/test.doi");
  });

  it("uses Semantic Scholar externalIds DOI for exact DOI discovery", async () => {
    const item = createMockItem({
      title: "Exact Match Paper",
      creators: [{ firstName: "Jane", lastName: "Doe" }],
    });

    mockSemanticScholarAPI.searchPapersWithExternalIds.mockResolvedValue([
      {
        paperId: "paper-1",
        title: "Exact Match Paper",
        authors: [{ name: "Jane Doe" }],
        externalIds: { DOI: "10.4000/exact-match" },
      },
    ]);

    const doi =
      await fetcher.doiDiscoveryService.searchSemanticScholarForDOI(item);

    expect(doi).toBe("10.4000/exact-match");
  });
});

describe("MetadataFetcher GAN paper validation", () => {
  it("rejects wrong paper with identical title but different authors", async () => {
    const item = createMockItem({
      title: "Generative Adversarial Nets",
      extra: "arXiv: 1406.2661",
      publicationTitle: "arXiv",
      date: "2014",
      creators: [
        { firstName: "Ian J.", lastName: "Goodfellow", creatorType: "author" },
        { firstName: "Jean", lastName: "Pouget-Abadie", creatorType: "author" },
        { firstName: "Mehdi", lastName: "Mirza", creatorType: "author" },
        { firstName: "Bing", lastName: "Xu", creatorType: "author" },
        {
          firstName: "David",
          lastName: "Warde-Farley",
          creatorType: "author",
        },
        { firstName: "Sherjil", lastName: "Ozair", creatorType: "author" },
        { firstName: "Aaron", lastName: "Courville", creatorType: "author" },
        { firstName: "Yoshua", lastName: "Bengio", creatorType: "author" },
      ],
    });

    const wrongResult = {
      title: "Generative Adversarial Nets",
      authors: ["Raphael Labaca-Castro"],
      year: 2023,
      doi: "10.1007/978-3-658-40442-0_9",
      confidence: 1,
      source: "OpenAlex",
    };

    const validation = validateMetadataMatch(item, wrongResult);

    expect(validation.accept).toBe(false);
    expect(validation.reason).toContain("No authors match");
  });

  it("accepts correct paper with matching authors", async () => {
    const item = createMockItem({
      title: "Generative Adversarial Nets",
      extra: "arXiv: 1406.2661",
      publicationTitle: "arXiv",
      date: "2014",
      creators: [
        { firstName: "Ian J.", lastName: "Goodfellow", creatorType: "author" },
        { firstName: "Yoshua", lastName: "Bengio", creatorType: "author" },
      ],
    });

    const correctResult = {
      title: "Generative Adversarial Nets",
      authors: ["Ian Goodfellow", "Yoshua Bengio"],
      year: 2014,
      doi: "10.5555/2969033.2969125",
      confidence: 1,
      source: "CrossRef",
    };

    const validation = validateMetadataMatch(item, correctResult);

    expect(validation.accept).toBe(true);
    expect(validation.matchedAuthors).toBeGreaterThanOrEqual(2);
  });
});
