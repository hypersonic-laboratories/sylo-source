// Where each deployment's per-person objects live: one function chooses the jurisdiction, and the namespace asks for exactly that one.
import { describe, expect, it } from "vitest";
import { type KeyReleaseEnv, personJurisdiction, personNamespace } from "./env.ts";
import type { PersonObject } from "./person.ts";

/** The jurisdictions a deployment's namespace asks for; the plain namespace and each jurisdiction's are told apart by identity. */
function asked(deployment: string | undefined): { readonly jurisdictions: string[]; readonly plain: boolean } {
  const jurisdictions: string[] = [];
  const within = {} as DurableObjectNamespace<PersonObject>;
  const plain = {
    jurisdiction(jurisdiction: string) {
      jurisdictions.push(jurisdiction);
      return within;
    },
  } as unknown as DurableObjectNamespace<PersonObject>;
  const env: KeyReleaseEnv = deployment === undefined ? { PERSON: plain } : { PERSON: plain, SYLO_ENV: deployment };
  const namespace = personNamespace(env);
  return { jurisdictions, plain: namespace === plain };
}

describe("the jurisdiction of the per-person objects", () => {
  it("is the EU's on staging and under an unknown name, as it always has been", () => {
    for (const deployment of ["staging", "development", "Production", "production ", "home", "us", "", undefined]) {
      expect(asked(deployment), String(deployment)).toEqual({ jurisdictions: ["eu"], plain: false });
    }
    expect(personJurisdiction("staging")).toBe("eu");
    expect(personJurisdiction(undefined)).toBe("eu");
  });

  it("is the United States' in production, and never the EU's", () => {
    expect(asked("production")).toEqual({ jurisdictions: ["us"], plain: false });
    expect(personJurisdiction("production")).toBe("us");
  });

  it("is none locally and in tests, where workerd has no jurisdictions", () => {
    expect(asked("local")).toEqual({ jurisdictions: [], plain: true });
    expect(personJurisdiction("local")).toBeUndefined();
  });
});
