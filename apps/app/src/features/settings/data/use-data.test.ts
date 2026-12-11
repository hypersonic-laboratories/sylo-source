// Which source Data controls is handed (./use-data), for every kind of build: a build with a backend gets Mepedia's own source, the
// whole account's download where its cut has it, and nothing of the designed page that has no backend;
// samples get the samples' download and the designed page; a build without the Mepedia tab gets no Mepedia;
// and the dev states stand nothing up outside the sample-data build. Everything the picker reaches for is stood in for: the switches,
// Mepedia's own picker, the stand-in session, the designed page and both downloads.
import { beforeEach, describe, expect, it, vi } from "vitest";

const build = vi.hoisted(() => ({
  mock: false,
  tab: true,
  dataNotes: true,
  dataDownload: true,
  keeping: true,
  calls: [] as string[],
  stoodOn: undefined as string | undefined,
  handed: undefined as unknown,
}));

vi.mock("@/api/config", () => ({
  get MOCK() {
    return build.mock;
  },
}));
vi.mock("@/release", () => ({
  RELEASE: {
    tabs: {
      get mepedia() {
        return build.tab;
      },
    },
    mepedia: {
      get keeping() {
        return build.keeping;
      },
    },
    settings: {
      get dataNotes() {
        return build.dataNotes;
      },
      get dataDownload() {
        return build.dataDownload;
      },
    },
  },
}));
vi.mock("../DataScreen", () => ({ DesignedData: () => null }));
vi.mock("./live-download", () => ({ liveDownload: { live: true } }));
vi.mock("./sample-download", () => ({ sampleDownload: { sample: true } }));
// the hook is called outside a render here: the source is made at once, as the first render makes it
vi.mock("react", () => ({ useMemo: (make: () => unknown) => make() }));
vi.mock("@/features/mepedia/noted/dev-notes", () => ({
  standInNotes: (state: string) => {
    build.calls.push(`standInNotes ${state}`);
    return { noted: { pretend: true }, hasPages: false, brings: { pretend: true }, keeping: { pretend: true } };
  },
}));
vi.mock("@/features/mepedia/noted/use-noted", () => ({
  devStateName: () => build.stoodOn,
  setDevNoted: (state: string) => build.calls.push(`setDevNoted ${state}`),
  setDevSource: (state: string, source: unknown) => {
    build.calls.push(`setDevSource ${state}`);
    build.stoodOn = state;
    build.handed = source;
  },
  useMepediaSource: () => MEPEDIA,
}));

const MEPEDIA = { noted: {}, hasPages: false } as never;
const LIVE = { live: true };
const SAMPLE = { sample: true };

async function picker(how: Partial<typeof build> = {}) {
  Object.assign(build, { mock: false, tab: true, dataNotes: true, dataDownload: true, keeping: true }, how);
  vi.resetModules();
  return await import("./use-data");
}

beforeEach(() => {
  build.calls = [];
  build.stoodOn = undefined;
  build.handed = undefined;
});

describe("the source Data controls is handed", () => {
  it("a build with a backend gets Mepedia's own source and the whole account's download, and no designed page, whatever its cut says", async () => {
    const { dataSourceFor, liveData } = await picker();
    for (const extras of [false, true]) {
      const source = dataSourceFor(MEPEDIA, { mock: false, tab: true, extras, download: true });
      expect(source).toEqual({ mepedia: MEPEDIA, download: LIVE });
      expect(source.mepedia).toBe(MEPEDIA);
      expect("Designed" in source).toBe(false);
    }
    expect(dataSourceFor(MEPEDIA, { mock: false, tab: true, extras: true, download: false })).toEqual({ mepedia: MEPEDIA });
    expect(liveData(MEPEDIA)).toEqual({ mepedia: MEPEDIA });
    expect(Object.keys(liveData(undefined))).toEqual([]);
  });

  it("samples get the samples' download, and the designed page only where the cut shows its sample parts", async () => {
    const { dataSourceFor } = await picker();
    expect(dataSourceFor(MEPEDIA, { mock: true, tab: true, extras: false, download: true })).toEqual({ mepedia: MEPEDIA, download: SAMPLE });
    expect(dataSourceFor(MEPEDIA, { mock: true, tab: true, extras: false, download: false })).toEqual({ mepedia: MEPEDIA });
    const whole = dataSourceFor(MEPEDIA, { mock: true, tab: true, extras: true, download: false });
    expect(whole.mepedia).toBe(MEPEDIA);
    expect(whole.download).toEqual(SAMPLE);
    expect(typeof whole.Designed).toBe("function");
  });

  it("a build without the Mepedia tab gets no Mepedia, so no row leads there", async () => {
    const { dataSourceFor } = await picker();
    for (const mock of [false, true]) {
      for (const extras of [false, true]) {
        expect(dataSourceFor(MEPEDIA, { mock, tab: false, extras, download: true }).mepedia).toBeUndefined();
      }
    }
    expect("Designed" in dataSourceFor(MEPEDIA, { mock: false, tab: false, extras: true, download: true })).toBe(false);
  });

  it("in every build there could be, the designed page is handed over exactly where the build runs on samples and its cut shows it", async () => {
    const { dataSourceFor } = await picker();
    for (const mock of [false, true]) {
      for (const tab of [false, true]) {
        for (const extras of [false, true]) {
          for (const download of [false, true]) {
            const build = { mock, tab, extras, download };
            const source = dataSourceFor(MEPEDIA, build);
            expect(source.Designed !== undefined, JSON.stringify(build)).toBe(mock && extras);
            expect(source.mepedia !== undefined, JSON.stringify(build)).toBe(tab);
            // the whole account's download never on samples, the samples' never with a backend
            expect(source.download, JSON.stringify(build)).toEqual(mock ? (download || extras ? SAMPLE : undefined) : download ? LIVE : undefined);
          }
        }
      }
    }
  });

  it("this build's own source is made from its switches, read once", async () => {
    // a build with a backend is never handed the designed page
    expect((await picker({ mock: false })).useDataSource()).toEqual({ mepedia: MEPEDIA, download: LIVE });
    expect((await picker({ mock: false, dataDownload: false })).useDataSource()).toEqual({ mepedia: MEPEDIA });
    // the sample-data build has the designed page
    expect(typeof (await picker({ mock: true })).useDataSource().Designed).toBe("function");
    // a build without the tab
    expect((await picker({ mock: false, tab: false })).useDataSource()).toEqual({ download: LIVE });
  });
});

describe("what the build has of the rows", () => {
  it("the rows need Settings' own switch and the Mepedia tab; the setting's row follows its page's switch", async () => {
    expect((await picker()).DATA_CUT).toEqual({ notes: true, keeping: true });
    expect((await picker({ tab: false })).DATA_CUT).toEqual({ notes: false, keeping: true });
    expect((await picker({ dataNotes: false })).DATA_CUT).toEqual({ notes: false, keeping: true });
    expect((await picker({ keeping: false })).DATA_CUT).toEqual({ notes: true, keeping: false });
  });
});

describe("the dev states", () => {
  it("stand nothing up in a build with a backend, whatever word is in the address", async () => {
    const { DATA_DEV_STATES, setDevData } = await picker({ mock: false });
    for (const state of [...DATA_DEV_STATES, "off", "anything"]) setDevData(state);
    expect(build.calls).toEqual([]);
    expect(build.handed).toBeUndefined();
  });

  it("in the sample-data build, stand Mepedia on its own states by its own names", async () => {
    const { setDevData } = await picker({ mock: true });
    setDevData(undefined);
    expect(build.calls).toEqual([]);
    for (const state of ["listed", "one", "more", "empty", "older", "sealed", "offline", "unread"]) setDevData(state);
    setDevData("reads");
    setDevData("off");
    setDevData("anything");
    expect(build.calls).toEqual([
      "setDevNoted listed",
      "setDevNoted one",
      "setDevNoted more",
      "setDevNoted empty",
      "setDevNoted older",
      "setDevNoted sealed",
      "setDevNoted offline",
      "setDevNoted unread",
      "setDevNoted sample",
      "setDevNoted off",
      "setDevNoted off",
    ]);
  });

  it("no-import is a pretend session with everything but a way to bring lines in, stood up once", async () => {
    const { setDevData } = await picker({ mock: true });
    setDevData("no-import");
    setDevData("no-import");
    expect(build.calls).toEqual(["standInNotes listed", "setDevSource data:no-import"]);
    expect(build.handed).toEqual({ noted: { pretend: true }, hasPages: false, keeping: { pretend: true } });
    expect(build.handed).not.toHaveProperty("brings");
  });
});
