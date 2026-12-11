// The NANP area codes your Sylo may call, the US states and the Canadian provinces and territories, each with the time zones its numbers can
// be in. The list is an allowlist on purpose: the NANP also covers the Caribbean, Bermuda and the US Pacific territories, whose calls are
// international in price and law, and the codes that aren't geographic at all (premium, personal, carrier codes). A code not here is never
// dialled. Toll-free codes are listed apart: they have no place, so the callee-local hours take every zone of the lower 48 for them.
//
// Where an area code spans zones (the Florida panhandle, the Texas border, the Canadian territories), every zone it touches is listed, and a
// call needs every one of them inside the calling hours. That costs a few hours at the ends of the day for those codes, and never calls
// anyone too early or too late. Zones are IANA names, read with `Intl` (Workers and Node ship full ICU).

const EASTERN = "America/New_York";
const CENTRAL = "America/Chicago";
const MOUNTAIN = "America/Denver";
const ARIZONA = "America/Phoenix";
const PACIFIC = "America/Los_Angeles";
const ALASKA = "America/Anchorage";
const ALEUTIAN = "America/Adak";
const HAWAII = "Pacific/Honolulu";
const ATLANTIC = "America/Halifax";
const NEWFOUNDLAND = "America/St_Johns";
const SASKATCHEWAN = "America/Regina";
const YUKON = "America/Whitehorse";

type Country = "US" | "CA";

interface Region {
  readonly country: Country;
  readonly zones: readonly string[];
  readonly codes: readonly number[];
}

/** By state or province, the codes and the zones their numbers can be in. Overlays share their parent's zones. */
const REGIONS: readonly Region[] = [
  // United States
  { country: "US", zones: [CENTRAL], codes: [205, 251, 256, 334, 483, 659, 938] }, // Alabama
  { country: "US", zones: [ALASKA, ALEUTIAN], codes: [907] },
  { country: "US", zones: [ARIZONA], codes: [480, 520, 602, 623] },
  { country: "US", zones: [ARIZONA, MOUNTAIN], codes: [928] }, // Arizona, with the Navajo Nation on daylight time
  { country: "US", zones: [CENTRAL], codes: [327, 479, 501, 870] }, // Arkansas
  {
    country: "US",
    zones: [PACIFIC],
    codes: [
      209, 213, 279, 310, 323, 341, 350, 369, 408, 415, 424, 442, 510, 530, 559, 562, 619, 626, 628, 650, 657, 661, 669, 707, 714, 738, 747, 760, 805, 818, 820,
      831, 837, 840, 858, 909, 916, 925, 949, 951,
    ],
  }, // California
  { country: "US", zones: [MOUNTAIN], codes: [303, 719, 720, 970, 983] }, // Colorado
  { country: "US", zones: [EASTERN], codes: [203, 475, 860, 959] }, // Connecticut
  { country: "US", zones: [EASTERN], codes: [302] }, // Delaware
  { country: "US", zones: [EASTERN], codes: [202, 771] }, // District of Columbia
  {
    country: "US",
    zones: [EASTERN],
    codes: [239, 305, 321, 324, 352, 386, 407, 561, 645, 656, 689, 727, 728, 754, 772, 786, 813, 863, 904, 941, 954],
  }, // Florida
  { country: "US", zones: [EASTERN, CENTRAL], codes: [448, 850] }, // the Florida panhandle
  { country: "US", zones: [EASTERN], codes: [229, 404, 470, 478, 678, 706, 762, 770, 912, 943] }, // Georgia
  { country: "US", zones: [HAWAII], codes: [808] },
  { country: "US", zones: [MOUNTAIN, PACIFIC], codes: [208, 986] }, // Idaho
  { country: "US", zones: [CENTRAL], codes: [217, 224, 309, 312, 331, 447, 464, 618, 630, 708, 730, 773, 779, 815, 847, 861, 872] }, // Illinois
  { country: "US", zones: [EASTERN], codes: [260, 317, 463, 765] }, // Indiana
  { country: "US", zones: [EASTERN, CENTRAL], codes: [219, 574, 812, 930] }, // Indiana, with its Central counties
  { country: "US", zones: [CENTRAL], codes: [319, 515, 563, 641, 712] }, // Iowa
  { country: "US", zones: [CENTRAL], codes: [316, 913] }, // Kansas
  { country: "US", zones: [CENTRAL, MOUNTAIN], codes: [620, 785] }, // western Kansas
  { country: "US", zones: [EASTERN], codes: [502, 606, 859] }, // Kentucky
  { country: "US", zones: [CENTRAL, EASTERN], codes: [270, 364] }, // western Kentucky
  { country: "US", zones: [CENTRAL], codes: [225, 318, 337, 457, 504, 985] }, // Louisiana
  { country: "US", zones: [EASTERN], codes: [207] }, // Maine
  { country: "US", zones: [EASTERN], codes: [227, 240, 301, 410, 443, 667] }, // Maryland
  { country: "US", zones: [EASTERN], codes: [339, 351, 413, 508, 617, 774, 781, 857, 978] }, // Massachusetts
  { country: "US", zones: [EASTERN], codes: [231, 248, 269, 313, 517, 586, 616, 679, 734, 810, 947, 989] }, // Michigan
  { country: "US", zones: [EASTERN, CENTRAL], codes: [906] }, // the Upper Peninsula
  { country: "US", zones: [CENTRAL], codes: [218, 320, 507, 612, 651, 763, 924, 952] }, // Minnesota
  { country: "US", zones: [CENTRAL], codes: [228, 601, 662, 769] }, // Mississippi
  { country: "US", zones: [CENTRAL], codes: [235, 314, 417, 557, 573, 636, 660, 816, 975] }, // Missouri
  { country: "US", zones: [MOUNTAIN], codes: [406] }, // Montana
  { country: "US", zones: [CENTRAL], codes: [402, 531] }, // Nebraska
  { country: "US", zones: [CENTRAL, MOUNTAIN], codes: [308] }, // western Nebraska
  { country: "US", zones: [PACIFIC], codes: [702, 725] }, // Nevada
  { country: "US", zones: [PACIFIC, MOUNTAIN], codes: [775] }, // northern Nevada, with West Wendover
  { country: "US", zones: [EASTERN], codes: [603] }, // New Hampshire
  { country: "US", zones: [EASTERN], codes: [201, 551, 609, 640, 732, 848, 856, 862, 908, 973] }, // New Jersey
  { country: "US", zones: [MOUNTAIN], codes: [505, 575] }, // New Mexico
  {
    country: "US",
    zones: [EASTERN],
    codes: [212, 315, 329, 332, 347, 363, 516, 518, 585, 607, 624, 631, 646, 680, 716, 718, 838, 845, 914, 917, 929, 934],
  }, // New York
  { country: "US", zones: [EASTERN], codes: [252, 336, 472, 704, 743, 828, 910, 919, 980, 984] }, // North Carolina
  { country: "US", zones: [CENTRAL, MOUNTAIN], codes: [701] }, // North Dakota
  { country: "US", zones: [EASTERN], codes: [216, 220, 234, 283, 326, 330, 380, 419, 436, 440, 513, 567, 614, 740, 937] }, // Ohio
  { country: "US", zones: [CENTRAL], codes: [405, 539, 572, 580, 918] }, // Oklahoma
  { country: "US", zones: [PACIFIC], codes: [503, 971] }, // Oregon
  { country: "US", zones: [PACIFIC, MOUNTAIN], codes: [458, 541] }, // Oregon, with Malheur County
  { country: "US", zones: [EASTERN], codes: [215, 223, 267, 272, 412, 445, 484, 570, 582, 610, 717, 724, 814, 835, 878] }, // Pennsylvania
  { country: "US", zones: [EASTERN], codes: [401] }, // Rhode Island
  { country: "US", zones: [EASTERN], codes: [803, 821, 839, 843, 854, 864] }, // South Carolina
  { country: "US", zones: [CENTRAL, MOUNTAIN], codes: [605] }, // South Dakota
  { country: "US", zones: [CENTRAL], codes: [615, 629, 731, 901] }, // Tennessee
  { country: "US", zones: [EASTERN, CENTRAL], codes: [423, 865, 931] }, // eastern Tennessee
  {
    country: "US",
    zones: [CENTRAL],
    codes: [210, 214, 254, 281, 325, 346, 361, 409, 430, 469, 512, 682, 713, 726, 737, 806, 817, 830, 832, 903, 936, 940, 945, 956, 972, 979],
  }, // Texas
  { country: "US", zones: [CENTRAL, MOUNTAIN], codes: [432] }, // west Texas
  { country: "US", zones: [MOUNTAIN], codes: [915] }, // El Paso
  { country: "US", zones: [MOUNTAIN], codes: [385, 435, 801] }, // Utah
  { country: "US", zones: [EASTERN], codes: [802] }, // Vermont
  { country: "US", zones: [EASTERN], codes: [276, 434, 540, 571, 686, 703, 757, 804, 826, 948] }, // Virginia
  { country: "US", zones: [PACIFIC], codes: [206, 253, 360, 425, 509, 564] }, // Washington
  { country: "US", zones: [EASTERN], codes: [304, 681] }, // West Virginia
  { country: "US", zones: [CENTRAL], codes: [262, 274, 353, 414, 534, 608, 715, 920] }, // Wisconsin
  { country: "US", zones: [MOUNTAIN], codes: [307] }, // Wyoming
  // Canada
  { country: "CA", zones: [MOUNTAIN], codes: [368, 403, 587, 780, 825] }, // Alberta
  { country: "CA", zones: [PACIFIC, MOUNTAIN], codes: [236, 250, 257, 604, 672, 778] }, // British Columbia, with its Mountain-time east
  { country: "CA", zones: [CENTRAL], codes: [204, 431, 584] }, // Manitoba
  { country: "CA", zones: [ATLANTIC], codes: [428, 506] }, // New Brunswick
  { country: "CA", zones: [NEWFOUNDLAND, ATLANTIC], codes: [709, 879] }, // Newfoundland and Labrador
  { country: "CA", zones: [ATLANTIC], codes: [782, 902] }, // Nova Scotia and Prince Edward Island
  {
    country: "CA",
    zones: [EASTERN],
    codes: [226, 249, 289, 343, 365, 382, 416, 437, 519, 548, 613, 647, 683, 705, 742, 753, 905, 942],
  }, // Ontario
  { country: "CA", zones: [EASTERN, CENTRAL], codes: [807] }, // northwestern Ontario
  { country: "CA", zones: [EASTERN], codes: [263, 354, 438, 450, 468, 514, 579, 819, 873] }, // Quebec
  { country: "CA", zones: [EASTERN, ATLANTIC], codes: [367, 418, 581] }, // eastern Quebec
  { country: "CA", zones: [SASKATCHEWAN, MOUNTAIN], codes: [306, 474, 639] }, // Saskatchewan, with Lloydminster
  { country: "CA", zones: [YUKON, MOUNTAIN, CENTRAL, EASTERN], codes: [867] }, // the three territories
];

/** The toll-free codes: shared by the US and Canada, with no place. */
export const TOLL_FREE_CODES: ReadonlySet<number> = new Set([800, 833, 844, 855, 866, 877, 888]);

/** The zones a toll-free number's callee-local hours are read in: the lower 48's, since the business could answer from any of them. */
export const TOLL_FREE_ZONES: readonly string[] = [EASTERN, CENTRAL, MOUNTAIN, PACIFIC];

export interface AreaCode {
  readonly country: Country;
  readonly zones: readonly string[];
}

const BY_CODE: ReadonlyMap<number, AreaCode> = (() => {
  const map = new Map<number, AreaCode>();
  for (const region of REGIONS) {
    for (const code of region.codes) {
      if (map.has(code)) {
        throw new Error(`area code ${code} is listed twice`);
      }
      map.set(code, { country: region.country, zones: region.zones });
    }
  }
  return map;
})();

/** The place of a geographic US or Canadian area code, or undefined for any other code (toll-free included: see `TOLL_FREE_CODES`). */
export function areaCode(code: number): AreaCode | undefined {
  return BY_CODE.get(code);
}

/** Every geographic code listed, for the tests. */
export function listedAreaCodes(): number[] {
  return [...BY_CODE.keys()].sort((a, b) => a - b);
}
