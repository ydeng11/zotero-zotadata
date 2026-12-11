import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PreprintProcessor } from "@/modules/PreprintProcessor";
import { createMockItem } from "../../../tests/__mocks__/zotero-items";

interface PreprintProcessorPrivateMethods {
  itemHasPDF(item: Zotero.Item): Promise<boolean>;
  downloadPublishedVersion(item: Zotero.Item, doi: string): Promise<void>;
}

describe("PreprintProcessor legacy compatibility", () => {
  let processor: PreprintProcessor;
  let mockCrossRefAPI: {
    fetchWorksByArxivId: ReturnType<typeof vi.fn>;
    fetchWorksByQuery: ReturnType<typeof vi.fn>;
    getCrossRefWorkMessage: ReturnType<typeof vi.fn>;
  };
  let mockSemanticScholarAPI: {
    searchPapersWithExternalIds: ReturnType<typeof vi.fn>;
  };

  beforeEach(() => {
    mockCrossRefAPI = {
      fetchWorksByArxivId: vi.fn().mockResolvedValue([]),
      fetchWorksByQuery: vi.fn().mockResolvedValue([]),
      getCrossRefWorkMessage: vi.fn().mockResolvedValue(null),
    };
    mockSemanticScholarAPI = {
      searchPapersWithExternalIds: vi.fn().mockResolvedValue([]),
    };

    processor = new PreprintProcessor(
      mockCrossRefAPI as never,
      mockSemanticScholarAPI as never,
    );

    vi.stubGlobal("Zotero", {
      ...globalThis.Zotero,
      locale: "en-US",
      ItemTypes: {
        getName: vi.fn((typeID: number) => {
          if (typeID === 1) return "journalArticle";
          if (typeID === 3) return "conferencePaper";
          if (typeID === 4) return "preprint";
          return "journalArticle";
        }),
        getID: vi.fn((name: string) => {
          if (name === "journalArticle") return 1;
          if (name === "conferencePaper") return 3;
          if (name === "preprint") return 4;
          return 1;
        }),
      },
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("downloads the published version when a published DOI is found and no PDF exists", async () => {
    const item = createMockItem({
      title: "Test arXiv Paper",
      publicationTitle: "arXiv",
      itemTypeID: 1,
    });

    vi.spyOn(PreprintProcessor, "isPreprintItem").mockReturnValue(true);
    vi.spyOn(processor, "findPublishedVersion").mockResolvedValue(
      "10.1000/published.doi",
    );
    vi.spyOn(processor, "updateItemAsPublishedVersion").mockResolvedValue(true);
    const processorInternals =
      processor as unknown as PreprintProcessorPrivateMethods;
    vi.spyOn(processorInternals, "itemHasPDF").mockResolvedValue(false);
    const downloadSpy = vi
      .spyOn(processorInternals, "downloadPublishedVersion")
      .mockResolvedValue(undefined);

    const result = await processor.processPreprintItem(item);

    expect(result).toEqual(
      expect.objectContaining({
        processed: true,
        foundPublished: true,
        converted: false,
      }),
    );
    expect(downloadSpy).toHaveBeenCalledWith(item, "10.1000/published.doi");
    expect(item.addTag).toHaveBeenCalledWith("Updated to Published Version", 1);
  });

  it("rejects a false-positive CrossRef arXiv match when the locale conflicts", async () => {
    mockCrossRefAPI.fetchWorksByArxivId.mockResolvedValue([
      {
        DOI: "10.4414/saez.2003.09782",
        title: [
          "Stiftung fur die berufliche Vorsorge der Leitenden Spitalarzte der Schweiz",
        ],
        type: "journal-article",
        language: "de",
        "container-title": ["Schweizerische Arztezeitung"],
      },
    ]);

    const item = createMockItem({
      title: "Coresets for Neural Topic Models",
      publicationTitle: "arXiv",
      url: "https://arxiv.org/abs/1605.09782",
      itemTypeID: 1,
    });

    await expect(processor.findPublishedVersion(item)).resolves.toBeNull();
  });

  it("accepts a CrossRef title match when the locale and title both align", async () => {
    mockCrossRefAPI.fetchWorksByQuery.mockResolvedValue([
      {
        DOI: "10.1000/published.doi",
        title: ["Attention Is All You Need"],
        type: "journal-article",
        language: "en",
        "container-title": ["NeurIPS"],
      },
    ]);

    const item = createMockItem({
      title: "Attention Is All You Need",
      publicationTitle: "arXiv",
      itemTypeID: 1,
      creators: [
        {
          firstName: "Ashish",
          lastName: "Vaswani",
          creatorType: "author",
        },
      ],
    });

    await expect(processor.findPublishedVersion(item)).resolves.toBe(
      "10.1000/published.doi",
    );
  });

  it("follows CrossRef's is-preprint-of link for a bioRxiv DOI", async () => {
    mockCrossRefAPI.getCrossRefWorkMessage.mockResolvedValue({
      DOI: "10.1101/2022.02.04.478858",
      title: ["A bioRxiv preprint"],
      type: "posted-content",
      relation: {
        "is-preprint-of": [
          { "id-type": "doi", id: "10.1038/s41598-022-13071-x" },
        ],
      },
    });

    const item = createMockItem({
      title: "A bioRxiv preprint",
      DOI: "10.1101/2022.02.04.478858",
      itemTypeID: 1,
    });

    expect(PreprintProcessor.isPreprintItem(item)).toBe(true);
    await expect(processor.findPublishedVersion(item)).resolves.toBe(
      "10.1038/s41598-022-13071-x",
    );
    expect(mockCrossRefAPI.getCrossRefWorkMessage).toHaveBeenCalledWith(
      "10.1101/2022.02.04.478858",
    );
  });

  it("skips preprint-server records that CrossRef labels as journal articles", async () => {
    mockCrossRefAPI.fetchWorksByQuery.mockResolvedValue([
      {
        DOI: "10.2139/ssrn.3456789",
        title: ["Monetary Policy and Bank Lending"],
        type: "journal-article",
        "container-title": ["SSRN Electronic Journal"],
      },
      {
        DOI: "10.26434/chemrxiv-2023-abc12",
        title: ["Monetary Policy and Bank Lending"],
        type: "journal-article",
      },
      {
        DOI: "10.1016/j.jfineco.2024.103800",
        title: ["Monetary Policy and Bank Lending"],
        type: "journal-article",
        "container-title": ["Journal of Financial Economics"],
      },
    ]);

    const item = createMockItem({
      title: "Monetary Policy and Bank Lending",
      url: "https://papers.ssrn.com/sol3/papers.cfm?abstract_id=3456789",
      itemTypeID: 1,
    });

    await expect(processor.findPublishedVersion(item)).resolves.toBe(
      "10.1016/j.jfineco.2024.103800",
    );
  });

  it("recognizes preprint servers without confusing them with arXiv or journals", async () => {
    const psyarxiv = createMockItem({
      title: "Memory and Mood",
      url: "https://psyarxiv.com/abc12",
      itemTypeID: 1,
    });
    await processor.convertToPreprint(psyarxiv);
    expect(psyarxiv.setField).toHaveBeenCalledWith("repository", "PsyArXiv");

    const researchSquare = createMockItem({
      title: "Soil Microbes",
      DOI: "10.21203/rs.3.rs-1234567/v1",
      itemTypeID: 1,
    });
    await processor.convertToPreprint(researchSquare);
    expect(researchSquare.setField).toHaveBeenCalledWith(
      "repository",
      "Research Square",
    );

    // Cold Spring Harbor journals share bioRxiv's 10.1101 prefix.
    const genomeResearch = createMockItem({
      title: "Genome Assembly",
      DOI: "10.1101/gr.277000.122",
      publicationTitle: "Genome Research",
      itemTypeID: 1,
    });
    await expect(
      processor.processPreprintItem(genomeResearch),
    ).resolves.toEqual(
      expect.objectContaining({ outcome: "skipped_not_preprint" }),
    );
  });

  it("passes the publication year from human-readable dates to CrossRef search", async () => {
    mockCrossRefAPI.fetchWorksByQuery.mockResolvedValue([]);

    const item = createMockItem({
      title: "Attention Is All You Need",
      date: "12 June 2017",
      publicationTitle: "arXiv",
      itemTypeID: 1,
      creators: [
        {
          firstName: "Ashish",
          lastName: "Vaswani",
          creatorType: "author",
        },
      ],
    });

    await processor.findPublishedVersion(item);

    expect(mockCrossRefAPI.fetchWorksByQuery).toHaveBeenCalledWith(
      expect.objectContaining({ year: 2017 }),
    );
  });

  it("normalizes arXiv IDs with version suffixes and trailing punctuation", () => {
    const item = createMockItem({
      extra: "arXiv: 1706.03762v2.",
      itemTypeID: 4,
    });

    expect(PreprintProcessor.extractArxivId(item)).toBe("1706.03762");
  });

  it("rejects locale-conflicting CrossRef metadata during update", async () => {
    mockCrossRefAPI.getCrossRefWorkMessage.mockResolvedValue({
      DOI: "10.4414/saez.2003.09782",
      title: [
        "Stiftung fur die berufliche Vorsorge der Leitenden Spitalarzte der Schweiz",
      ],
      type: "journal-article",
      language: "de",
      "container-title": ["Schweizerische Arztezeitung"],
    });

    const item = createMockItem({
      title: "Coresets for Neural Topic Models",
      publicationTitle: "arXiv",
      itemTypeID: 1,
    });

    await expect(
      processor.updateItemAsPublishedVersion(item, "10.4414/saez.2003.09782"),
    ).resolves.toBe(false);

    expect(item.setField).not.toHaveBeenCalledWith("DOI", expect.anything());
    expect(item.setField).not.toHaveBeenCalledWith("title", expect.anything());
  });

  it("prefers CrossRef original-title over translated title after acceptance", async () => {
    mockCrossRefAPI.getCrossRefWorkMessage.mockResolvedValue({
      DOI: "10.1000/published.doi",
      title: ["Aufmerksamkeit ist alles, was man braucht"],
      "original-title": ["Attention Is All You Need"],
      type: "journal-article",
      language: "en",
      "container-title": ["NeurIPS"],
      published: {
        "date-parts": [[2017]],
      },
      author: [
        {
          given: "Ashish",
          family: "Vaswani",
        },
      ],
    });

    const item = createMockItem({
      title: "Attention is all you need (preprint)",
      publicationTitle: "arXiv",
      itemTypeID: 1,
    });

    await expect(
      processor.updateItemAsPublishedVersion(item, "10.1000/published.doi"),
    ).resolves.toBe(true);

    expect(item.setField).toHaveBeenCalledWith(
      "title",
      "Attention Is All You Need",
    );
  });

  it("normalizes DOI values before writing published CrossRef metadata", async () => {
    mockCrossRefAPI.getCrossRefWorkMessage.mockResolvedValue({
      DOI: "HTTPS://DOI.ORG/10.1000/Published.DOI.",
      title: ["Published Paper"],
      type: "journal-article",
      language: "en",
    });

    const item = createMockItem({
      title: "Published Paper",
      publicationTitle: "arXiv",
      itemTypeID: 4,
    });

    await expect(
      processor.updateItemAsPublishedVersion(item, "10.1000/published.doi"),
    ).resolves.toBe(true);

    expect(item.setField).toHaveBeenCalledWith("DOI", "10.1000/published.doi");
  });

  it("uses the shared CrossRef creator normalization for published versions", async () => {
    mockCrossRefAPI.getCrossRefWorkMessage.mockResolvedValue({
      DOI: "10.1000/published.doi",
      title: ["Published Paper"],
      type: "journal-article",
      language: "en",
      author: [
        { given: "María José", family: "de la Cruz" },
        { name: "Global Forecasting Team" },
        { name: "Hospital, Medical University, City, Country" },
        { name: "" },
      ],
    });
    const item = createMockItem({
      title: "Published Paper",
      publicationTitle: "arXiv",
      itemTypeID: 4,
      creators: [
        { firstName: "Volume", lastName: "Editor", creatorTypeID: 10 },
      ],
    });

    await processor.updateItemAsPublishedVersion(item, "10.1000/published.doi");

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
      { firstName: "Volume", lastName: "Editor", creatorTypeID: 10 },
    ]);
  });
});
