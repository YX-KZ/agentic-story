// Mounted tests for the one model screen.
//
// The behaviours worth pinning are the decisions, not the styling: a
// known-good same-family model is preselected so the primary button reads
// Play (one thoughtless click), the author's ladder leads with its
// recommended row for the download case, refuted/unsupported models are
// annotated as their own thing (never "too big"), the checkbox writes an
// explicit per-story choice, and a resolver election remembers the pick
// implicitly so the screen appears once per story — while a player-forced
// election (override mode) persists nothing uninvited.

import { fireEvent, render, waitFor, within } from "@testing-library/svelte";
import { beforeEach, describe, expect, it, vi } from "vitest";

const setStoryModelPref = vi.fn(async (..._args: unknown[]) => {});
const loadModel = vi.fn(async () => true);
const listLocalChatModels = vi.fn(async (..._args: unknown[]): Promise<unknown[]> => []);
const browseChatModels = vi.fn(async (..._args: unknown[]): Promise<unknown> => {
  throw new Error("offline");
});

vi.mock("$lib/bridge", () => ({
  HIDDEN_REASON_LABELS: {
    wont_load_here: "This computer couldn't load it",
    far_too_large: "Too large for this computer",
    may_not_fit: "May not fit in memory",
    no_better_than_smaller: "No better than a smaller one",
    older_format: "Older format",
    heavily_compressed: "Heavily compressed",
  },
  browseChatModels: (...args: unknown[]) => browseChatModels(...args),
  downloadChatModelSelection: vi.fn(async () => {}),
  downloadStoryLlmModel: vi.fn(async () => "downloaded.gguf"),
  listLocalChatModels: (...args: unknown[]) => listLocalChatModels(...args),
  onDownloadProgress: vi.fn(async () => () => {}),
  setStoryModelPref: (...args: unknown[]) => setStoryModelPref(...args),
}));

vi.mock("$lib/stores/transparencyStore", () => ({
  addLogEntry: vi.fn(),
}));

const queueModelDownload = vi.fn();
const openOverlay = vi.fn();

vi.mock("$lib/stores/downloadStore", () => ({
  queueIsBusy: () => false,
  queueModelDownload: (...args: unknown[]) => queueModelDownload(...args),
}));

vi.mock("$lib/stores/overlayStore", () => ({
  openOverlay: (...args: unknown[]) => openOverlay(...args),
}));

import ModelSelectorDialog from "./ModelSelectorDialog.svelte";

const fit = (verdict: string) => ({
  verdict,
  basis: "estimated",
  weights_bytes: 1,
  kv_bytes: 1,
  overhead_bytes: 1,
  required_bytes: 3,
  budget_bytes: 10,
  n_parallel: 7,
  per_slot_ctx: 8192,
  device_bytes: 3,
  host_bytes: 0,
  spill_fraction: 0,
  host_budget_bytes: 0,
  cpu_layers: 0,
});

function local(
  name: string,
  opts: { verdict?: string; family?: string; fitVerdict?: string } = {}
) {
  return {
    name,
    relative_path: name,
    path: `/models/${name}`,
    size_bytes: 20_000_000_000,
    sha256: null,
    source_url: null,
    is_vlm: false,
    verdict: opts.verdict ?? "unknown",
    fit: fit(opts.fitVerdict ?? "fits"),
    family: opts.family ?? null,
  };
}

const GEMMA_BROWSE = {
  repo: "unsloth/gemma-4-26B-A4B-it-GGUF",
  display_name: "Unsloth — gemma 4 26B A4B it",
  budget: {},
  n_parallel: 7,
  per_slot_ctx: 8192,
  cache_status: "hit",
  options: [
    {
      label: "UD-Q5_K_S",
      path: "gemma-4-26B-A4B-it-UD-Q5_K_S.gguf",
      url: "https://huggingface.co/unsloth/gemma-4-26B-A4B-it-GGUF/resolve/main/gemma-4-26B-A4B-it-UD-Q5_K_S.gguf",
      sha256: null,
      total_bytes: 17_600_000_000,
      file_count: 1,
      fit: fit("fits"),
      installed: false,
      recommended: true,
      authored: false,
      hidden_reason: null,
      heavily_compressed: false,
    },
    {
      label: "UD-Q8_K_XL",
      path: "gemma-4-26B-A4B-it-UD-Q8_K_XL.gguf",
      url: "https://huggingface.co/unsloth/gemma-4-26B-A4B-it-GGUF/resolve/main/gemma-4-26B-A4B-it-UD-Q8_K_XL.gguf",
      sha256: null,
      total_bytes: 25_700_000_000,
      file_count: 1,
      fit: fit("wont_fit"),
      installed: false,
      recommended: false,
      authored: false,
      hidden_reason: "may_not_fit",
      heavily_compressed: false,
    },
  ],
  projector: null,
  draft: null,
  fallback: null,
};

/** The 26B ladder as the min-spec laptop sees it: the 3-bit row is the pick
 *  (and heavily compressed), the 4-bit row a tight RAM spill. */
const MIN_SPEC_BROWSE = {
  ...GEMMA_BROWSE,
  options: [
    {
      ...GEMMA_BROWSE.options[0],
      label: "UD-Q3_K_XL",
      path: "gemma-4-26B-A4B-it-UD-Q3_K_XL.gguf",
      url: "https://huggingface.co/unsloth/gemma-4-26B-A4B-it-GGUF/resolve/main/gemma-4-26B-A4B-it-UD-Q3_K_XL.gguf",
      total_bytes: 12_900_000_000,
      fit: fit("fits_spill"),
      recommended: true,
      heavily_compressed: true,
    },
    {
      ...GEMMA_BROWSE.options[1],
      label: "UD-Q4_K_S",
      path: "gemma-4-26B-A4B-it-UD-Q4_K_S.gguf",
      url: "https://huggingface.co/unsloth/gemma-4-26B-A4B-it-GGUF/resolve/main/gemma-4-26B-A4B-it-UD-Q4_K_S.gguf",
      total_bytes: 16_500_000_000,
      fit: fit("tight_spill"),
      hidden_reason: "may_not_fit",
    },
  ],
};

/** E4B standing in for the 26B on a machine that cannot hold any 26B. */
const E4B_BROWSE = {
  ...GEMMA_BROWSE,
  repo: "unsloth/gemma-4-E4B-it-GGUF",
  display_name: "Unsloth — gemma 4 E4B it",
  options: [
    {
      ...GEMMA_BROWSE.options[0],
      label: "UD-Q5_K_XL",
      path: "gemma-4-E4B-it-UD-Q5_K_XL.gguf",
      url: "https://huggingface.co/unsloth/gemma-4-E4B-it-GGUF/resolve/main/gemma-4-E4B-it-UD-Q5_K_XL.gguf",
      total_bytes: 6_600_000_000,
      fit: fit("fits"),
      recommended: true,
    },
  ],
};

function preflight(overrides: Record<string, unknown> = {}) {
  return {
    status: "missing_safe",
    story_id: "test_story",
    requested_url:
      "https://huggingface.co/unsloth/gemma-4-26B-A4B-it-GGUF/resolve/main/gemma-4-26B-A4B-it-UD-Q5_K_S.gguf",
    requested_sha256: null,
    inferred_filename: "gemma-4-26B-A4B-it-UD-Q5_K_S.gguf",
    model_path: null,
    candidate_model: null,
    local_models: [],
    unsafe_reason: null,
    message: null,
    requested_family: "Gemma 4",
    resolved_family: null,
    family_mismatch: false,
    family_warning_suppressed: false,
    family_key: "gemma-4",
    ...overrides,
  } as never;
}

function mount(overrides: Record<string, unknown> = {}, mode: "resolver" | "override" = "resolver") {
  return render(ModelSelectorDialog, {
    props: {
      preflight: preflight(overrides),
      mode,
      loadModel: loadModel as never,
      onPlay: vi.fn(),
      onClose: vi.fn(),
    },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  browseChatModels.mockResolvedValue(GEMMA_BROWSE);
  listLocalChatModels.mockResolvedValue([]);
});

describe("ModelSelectorDialog", () => {
  it.each(["resolver", "override"] as const)("keeps a story without _llm_url local in %s mode", async (mode) => {
    listLocalChatModels.mockResolvedValue([
      local("local-model.gguf", { verdict: "proven" }),
    ]);
    const { getByRole } = mount({
      status: "no_request",
      requested_url: null,
      inferred_filename: null,
      requested_family: null,
      family_key: null,
    }, mode);
    await waitFor(() => getByRole("button", { name: /^Play$/ }));
    expect(browseChatModels).not.toHaveBeenCalled();
    await fireEvent.click(getByRole("button", { name: /^Play$/ }));
    await waitFor(() => expect(loadModel).toHaveBeenCalled());
    expect(browseChatModels).not.toHaveBeenCalled();
    expect(queueModelDownload).not.toHaveBeenCalled();
    expect(openOverlay).not.toHaveBeenCalled();
  });

  it("preselects a known-good same-family model so the primary button is Play", async () => {
    listLocalChatModels.mockResolvedValue([
      local("gemma-4-26B-A4B-it-UD-Q6_K.gguf", { verdict: "proven", family: "Gemma 4" }),
      local("Mistral-Small-24B-UD-Q5_K_XL.gguf", { verdict: "proven", family: "Mistral" }),
    ]);
    const { getByRole, getAllByText } = mount();
    await waitFor(() => {
      expect(getByRole("button", { name: /^Play$/ })).toBeTruthy();
    });
    // The proven rows are badged as such — the whole point of run history.
    expect(getAllByText("Verified Working").length).toBeGreaterThanOrEqual(2);
  });

  /** RTX Spark report: Download All had fetched the dense 31B for image
   *  analysis, and a story asking for the 26B-A4B preselected it for chat. */
  it("does not preselect another size of the family over the requested one", async () => {
    listLocalChatModels.mockResolvedValue([
      local("gemma-4-31B-it-UD-Q6_K_XL.gguf", { verdict: "proven", family: "Gemma 4" }),
    ]);
    const { getByRole } = mount();
    await waitFor(() => getByRole("button", { name: /^Download$/ }));
    const ladder = within(getByRole("radiogroup", { name: "Model sizes" }));
    const selected = ladder.getByRole("radio", { checked: true }) as HTMLInputElement;
    expect(selected.value).toBe(`remote:${GEMMA_BROWSE.options[0].path}`);
  });

  it("falls back to another size of the family when the repo cannot be listed", async () => {
    browseChatModels.mockRejectedValue(new Error("offline"));
    listLocalChatModels.mockResolvedValue([
      local("Mistral-Small-24B-UD-Q5_K_XL.gguf", { verdict: "proven", family: "Mistral" }),
      local("gemma-4-31B-it-UD-Q6_K_XL.gguf", { family: "Gemma 4" }),
    ]);
    const { getByRole } = mount();
    await waitFor(() => getByRole("button", { name: /^Play$/ }));
    await fireEvent.click(getByRole("button", { name: /^Play$/ }));
    await waitFor(() => expect(loadModel).toHaveBeenCalledWith("gemma-4-31B-it-UD-Q6_K_XL.gguf"));
  });

  it("leads with the author's ladder and offers Download via the Model Manager", async () => {
    const { getByText, getByRole } = mount();
    await waitFor(() => {
      expect(getByText("Recommended")).toBeTruthy();
    });
    expect(browseChatModels).toHaveBeenCalledExactlyOnceWith(GEMMA_BROWSE.options[0].url, {
      allowFallback: true,
    });
    // Recommended remote row preselected → primary offers the download.
    const download = getByRole("button", { name: /^Download$/ });
    expect(download).toBeTruthy();
    // Won't-fit rows hide behind "show more" instead of disappearing.
    expect(getByText(/Show 1 more/)).toBeTruthy();
    // Download hands off to the queue + Model Manager — the player can keep
    // using the app while gigabytes arrive.
    await fireEvent.click(download);
    await waitFor(() => {
      expect(queueModelDownload).toHaveBeenCalledWith(
        expect.objectContaining({ storyId: "test_story" })
      );
      expect(openOverlay).toHaveBeenCalledWith("model-manager");
    });
  });

  it("annotates unsupported models as Incompatible, never a size problem", async () => {
    listLocalChatModels.mockResolvedValue([
      local("Qwen3.8-27B-UD-Q6_K_XL.gguf", { verdict: "unsupported", family: "Qwen 3.8" }),
    ]);
    const { getByText, queryByText } = mount();
    await waitFor(() => {
      expect(getByText("Incompatible")).toBeTruthy();
    });
    expect(queryByText(/too large/i)).toBeNull();
    const row = getByText("Qwen3.8-27B-UD-Q6_K_XL").closest("label");
    expect(row?.textContent).not.toContain("Fits on this PC");
  });

  /** The Qwen 3.8 report: the load fails, the error dialog appears — and the
   *  row behind it kept its green "Fits on this PC". After a failed load the
   *  list re-reads run history, so the row now says Incompatible. */
  it("re-reads verdicts after a failed load so the row stops claiming it fits", async () => {
    loadModel.mockResolvedValueOnce(false);
    listLocalChatModels
      .mockResolvedValueOnce([
        local("gemma-4-26B-A4B-it-UD-Q6_K.gguf", { verdict: "unknown", family: "Gemma 4" }),
      ])
      .mockResolvedValueOnce([
        local("gemma-4-26B-A4B-it-UD-Q6_K.gguf", {
          verdict: "unsupported",
          family: "Gemma 4",
        }),
      ]);
    const { getByRole, getByText } = mount();
    await waitFor(() => getByRole("button", { name: /^Play$/ }));
    await fireEvent.click(getByRole("button", { name: /^Play$/ }));
    await waitFor(() => {
      expect(getByText("Incompatible")).toBeTruthy();
    });
    const row = getByText("gemma-4-26B-A4B-it-UD-Q6_K").closest("label");
    expect(row?.textContent).not.toContain("Fits on this PC");
  });

  /** A Mixture-of-Experts model on a small graphics card runs with its
   *  experts in system RAM. That is an offer, not a failure: it gets its own
   *  tag, on the ladder and among the installed models, and is never called
   *  too large — which is what the same model read as before the device/host
   *  split, right after the machine had run it. */
  it("tags a model that runs partly from system RAM as fitting, slower", async () => {
    browseChatModels.mockResolvedValue({
      ...GEMMA_BROWSE,
      options: [{ ...GEMMA_BROWSE.options[0], fit: fit("fits_spill") }],
    });
    listLocalChatModels.mockResolvedValue([
      local("gemma-4-26B-A4B-it-UD-Q4_K_M.gguf", {
        verdict: "proven",
        family: "Gemma 4",
        fitVerdict: "fits_spill",
      }),
    ]);
    const { getByText, queryByText } = mount();
    await waitFor(() => getByText("gemma-4-26B-A4B-it-UD-Q4_K_M"));
    const ladderRow = getByText("UD-Q5_K_S").closest("label");
    expect(ladderRow?.textContent).toContain("Fits — Slower");
    expect(ladderRow?.textContent).not.toContain("Fits on This PC");
    const localRow = getByText("gemma-4-26B-A4B-it-UD-Q4_K_M").closest("label");
    expect(localRow?.textContent).toContain("Verified Working");
    expect(localRow?.textContent).toContain("Fits — Slower");
    expect(queryByText(/too large/i)).toBeNull();
  });

  /** A 16 GB card holds most of the four-bit file and plays it fast. With
   *  only a small part in system RAM the row reads as fitting, on the ladder
   *  and among the installed models — never "slower". */
  it("tags a model with only a small part in system RAM as fitting", async () => {
    const light = { ...fit("fits_spill"), spill_fraction: 0.36, light_spill: true };
    browseChatModels.mockResolvedValue({
      ...GEMMA_BROWSE,
      options: [{ ...GEMMA_BROWSE.options[0], fit: light }],
    });
    listLocalChatModels.mockResolvedValue([
      { ...local("gemma-4-26B-A4B-it-UD-Q4_K_XL.gguf", { family: "Gemma 4" }), fit: light },
    ]);
    const { getByText, queryByText } = mount();
    await waitFor(() => getByText("gemma-4-26B-A4B-it-UD-Q4_K_XL"));
    const ladderRow = getByText("UD-Q5_K_S").closest("label");
    expect(ladderRow?.textContent).toContain("Fits on This PC");
    const localRow = getByText("gemma-4-26B-A4B-it-UD-Q4_K_XL").closest("label");
    expect(localRow?.textContent).toContain("Fits on This PC");
    expect(queryByText("Fits — Slower")).toBeNull();
    expect(ladderRow?.querySelector(".quant-tag.fits")?.getAttribute("title")).toMatch(/plays fast/);
  });

  /** On the minimum-spec laptop the 3-bit file is the pick. Both facts show
   *  at once — recommended AND heavily compressed — and the download is one
   *  click. The tight 4-bit row says why it is not the pick, never "slower". */
  it("shows Recommended and Heavily compressed together on a 3-bit row", async () => {
    browseChatModels.mockResolvedValue(MIN_SPEC_BROWSE);
    const { getByText, getByRole } = mount();
    await waitFor(() => getByText("Recommended"));
    const q3 = getByText("UD-Q3_K_XL").closest("label");
    expect(q3?.textContent).toContain("Recommended");
    expect(q3?.textContent).toContain("Heavily compressed");
    expect(q3?.textContent).toContain("Fits — Slower");
    expect(getByRole("button", { name: /^Download$/ })).toBeTruthy();
    // The tight row sits behind "show more"; once shown it carries the RAM warning.
    await fireEvent.click(getByText(/Show 1 more/));
    const q4 = getByText("UD-Q4_K_S").closest("label");
    expect(q4?.textContent).toContain("May Not Fit — RAM");
    expect(q4?.textContent).not.toContain("Fits — Slower");
    expect(q4?.textContent).not.toContain("Recommended");
  });

  /** A repo-form request browses the repo, not the file preflight picked
   *  from it — so the picked quant is not badged as the author's file. */
  it("browses a repo-form request by repo and shows no Author's choice badge", async () => {
    browseChatModels.mockResolvedValue(MIN_SPEC_BROWSE);
    const { getByText, queryByText } = mount({
      requested_url: MIN_SPEC_BROWSE.options[0].url,
      inferred_filename: "gemma-4-26B-A4B-it-UD-Q3_K_XL.gguf",
      requested_repo: "unsloth/gemma-4-26B-A4B-it-GGUF",
      resolved_repo: "unsloth/gemma-4-26B-A4B-it-GGUF",
    });
    await waitFor(() => getByText("Recommended"));
    expect(browseChatModels).toHaveBeenCalledExactlyOnceWith("unsloth/gemma-4-26B-A4B-it-GGUF", {
      allowFallback: true,
    });
    expect(queryByText("Author's choice")).toBeNull();
  });

  /** Below the 26B's minimum spec the family's smaller sibling leads: E4B is
   *  recommended, the requested 26B sizes wait behind a caret with a warning
   *  that their verdicts may be wrong, and a 26B download still queues under
   *  the 26B repo. */
  it("leads with the sibling ladder when nothing in the requested repo is recommendable", async () => {
    const requested = {
      ...MIN_SPEC_BROWSE,
      options: MIN_SPEC_BROWSE.options.map((o) => ({
        ...o,
        recommended: false,
        fit: fit("tight_spill"),
        hidden_reason: "may_not_fit",
      })),
      fallback: E4B_BROWSE,
    };
    browseChatModels.mockResolvedValue(requested);
    const { getByText, getByRole, queryByText } = mount({
      requested_url: MIN_SPEC_BROWSE.options[0].url,
      inferred_filename: "gemma-4-26B-A4B-it-UD-Q3_K_XL.gguf",
      requested_repo: "unsloth/gemma-4-26B-A4B-it-GGUF",
      resolved_repo: "unsloth/gemma-4-E4B-it-GGUF",
    });
    await waitFor(() => getByText("Recommended"));
    const heading = getByText(/is recommended instead/);
    expect(heading.textContent).toContain(E4B_BROWSE.display_name);
    expect(heading.textContent).toContain(MIN_SPEC_BROWSE.display_name);
    // The E4B row leads and is preselected for download.
    const e4b = getByText("UD-Q5_K_XL").closest("label");
    expect(e4b?.textContent).toContain("Recommended");
    expect(getByRole("button", { name: /^Download$/ })).toBeTruthy();
    // The 26B sizes are not shown until asked for.
    expect(queryByText("UD-Q3_K_XL")).toBeNull();
    await fireEvent.click(getByText(/Show .* sizes anyway/));
    expect(getByText(/need more memory than has been detected/)).toBeTruthy();
    const q3 = getByText("UD-Q3_K_XL").closest("label");
    expect(q3?.textContent).toContain("May Not Fit — RAM");
    // Choosing a 26B row anyway downloads it from the 26B repo.
    await fireEvent.click(within(q3 as HTMLElement).getByRole("radio"));
    await fireEvent.click(getByRole("button", { name: /^Download$/ }));
    await waitFor(() => {
      expect(queueModelDownload).toHaveBeenCalledWith(
        expect.objectContaining({ repo: "unsloth/gemma-4-26B-A4B-it-GGUF" })
      );
    });
  });

  it("writes an explicit favorite when the checkbox is ticked", async () => {
    listLocalChatModels.mockResolvedValue([
      local("gemma-4-26B-A4B-it-UD-Q6_K.gguf", { verdict: "proven", family: "Gemma 4" }),
    ]);
    const { getByRole, getByLabelText } = mount();
    await waitFor(() => getByRole("button", { name: /^Play$/ }));
    await fireEvent.click(getByLabelText(/Don't ask again for this story/));
    await fireEvent.click(getByRole("button", { name: /^Play$/ }));
    await waitFor(() => {
      expect(setStoryModelPref).toHaveBeenCalledWith(
        "test_story",
        "gemma-4-26B-A4B-it-UD-Q6_K.gguf",
        expect.objectContaining({ implicit: false })
      );
    });
  });

  it("remembers a resolver election implicitly, so it happens once per story", async () => {
    listLocalChatModels.mockResolvedValue([
      local("gemma-4-26B-A4B-it-UD-Q6_K.gguf", { verdict: "proven", family: "Gemma 4" }),
    ]);
    const { getByRole } = mount();
    await waitFor(() => getByRole("button", { name: /^Play$/ }));
    await fireEvent.click(getByRole("button", { name: /^Play$/ }));
    await waitFor(() => {
      expect(loadModel).toHaveBeenCalled();
      expect(setStoryModelPref).toHaveBeenCalledWith(
        "test_story",
        "gemma-4-26B-A4B-it-UD-Q6_K.gguf",
        expect.objectContaining({ implicit: true })
      );
    });
  });

  it("never persists a player-forced election without the checkbox", async () => {
    listLocalChatModels.mockResolvedValue([
      local("gemma-4-26B-A4B-it-UD-Q6_K.gguf", { verdict: "proven", family: "Gemma 4" }),
    ]);
    const { getByRole } = mount({}, "override");
    await waitFor(() => getByRole("button", { name: /^Play$/ }));
    await fireEvent.click(getByRole("button", { name: /^Play$/ }));
    await waitFor(() => expect(loadModel).toHaveBeenCalled());
    expect(setStoryModelPref).not.toHaveBeenCalled();
  });

  /** A recommended quant that is already downloaded is the one-click answer:
   *  it comes preselected and the primary button reads Play. */
  it("preselects a downloaded recommended quant so Play is one click", async () => {
    browseChatModels.mockResolvedValue({
      ...GEMMA_BROWSE,
      options: [
        {
          ...GEMMA_BROWSE.options[0],
          label: "UD-Q5_K_M",
          path: "gemma-4-26B-A4B-it-UD-Q5_K_M.gguf",
          recommended: true,
          installed: true,
        },
      ],
    });
    listLocalChatModels.mockResolvedValue([
      local("gemma-4-26B-A4B-it-UD-Q5_K_M.gguf", { verdict: "unknown", family: "Gemma 4" }),
      local("gemma-4-26B-A4B-it-UD-Q6_K.gguf", { verdict: "proven", family: "Gemma 4" }),
    ]);
    const { getByRole } = mount();
    await waitFor(() => {
      expect(getByRole("button", { name: /^Play$/ })).toBeTruthy();
    });
    const selected = getByRole("radio", { checked: true }) as HTMLInputElement;
    expect(selected.value).toBe("remote:gemma-4-26B-A4B-it-UD-Q5_K_M.gguf");
  });

  it("waits for the local scan and keeps Memory Test's downloaded quant in the top list", async () => {
    const name = "gemma-4-26B-A4B-it-UD-Q5_K_M.gguf";
    browseChatModels.mockResolvedValue({
      ...GEMMA_BROWSE,
      options: [
        { ...GEMMA_BROWSE.options[0], recommended: false },
        {
          ...GEMMA_BROWSE.options[0],
          label: "UD-Q6_K",
          path: "gemma-4-26B-A4B-it-UD-Q6_K.gguf",
          authored: true,
          recommended: false,
        },
        {
          ...GEMMA_BROWSE.options[0],
          label: "UD-Q5_K_M",
          bits_per_weight: 5,
          path: name,
          installed: true,
        },
      ],
    });
    let finishScan!: (models: unknown[]) => void;
    listLocalChatModels.mockImplementationOnce(() => new Promise((resolve) => { finishScan = resolve; }));
    const { getByRole, getByText, queryByRole } = mount({ story_id: "memory_test" });
    await waitFor(() => getByText("Recommended"));
    expect(queryByRole("radio", { checked: true })).toBeNull();
    finishScan([
      local(name, { verdict: "proven", family: "Gemma 4" }),
      local("Qwen3.8-27B-UD-Q6_K_XL.gguf", { family: "Qwen 3.8" }),
    ]);
    await waitFor(() => getByRole("button", { name: /^Play$/ }));
    const ladder = within(getByRole("radiogroup", { name: "Model sizes" }));
    const selected = ladder.getByRole("radio", { checked: true }) as HTMLInputElement;
    expect(selected.value).toBe(`remote:${name}`);
    expect(selected.closest("label")?.textContent).toContain("Downloaded");
    expect(selected.closest("label")?.textContent).toContain("Recommended");
    expect(selected.closest("label")?.textContent).toContain("Verified Working");
    expect(within(getByRole("radiogroup", { name: "Installed models" })).getAllByRole("radio")).toHaveLength(1);
    await fireEvent.click(getByRole("button", { name: /^Play$/ }));
    await waitFor(() => expect(loadModel).toHaveBeenCalledWith(name));
    expect(queueModelDownload).not.toHaveBeenCalled();
  });

  it.each(["unsupported", "refuted"])("removes a downloaded recommendation after a %s load", async (verdict) => {
    const name = GEMMA_BROWSE.options[0].path;
    browseChatModels.mockResolvedValue({
      ...GEMMA_BROWSE,
      options: [{ ...GEMMA_BROWSE.options[0], installed: true }],
    });
    listLocalChatModels
      .mockResolvedValueOnce([local(name, { family: "Gemma 4" })])
      .mockResolvedValueOnce([local(name, { verdict, family: "Gemma 4" })]);
    loadModel.mockResolvedValueOnce(false);
    const { getByRole, queryByText, getByText } = mount();
    await waitFor(() => getByRole("button", { name: /^Play$/ }));
    expect(getByText("Recommended")).toBeTruthy();
    await fireEvent.click(getByRole("button", { name: /^Play$/ }));
    await waitFor(() => getByText(verdict === "unsupported" ? "Incompatible" : "Ran Out of Memory Here"));
    expect(queryByText("Recommended")).toBeNull();
    expect(queryByText("Fits on This PC")).toBeNull();
    expect(browseChatModels).toHaveBeenCalledTimes(2);
  });

  it("styles an unsafe source's download as Download Anyway", async () => {
    const { getByRole } = mount({
      status: "unsafe",
      unsafe_reason: "URL does not use HTTPS",
    });
    await waitFor(() => {
      expect(getByRole("button", { name: /Download Anyway/ })).toBeTruthy();
    });
  });
});
