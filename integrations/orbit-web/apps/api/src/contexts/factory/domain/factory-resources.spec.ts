// CAPACITY-AWARE SOFTWARE FACTORY RESOURCE FITTING TESTS:
// Proves default Software Factory resource selection fits BOTH compute and storage cleanly across
// large hosts (full Developer), medium pools (Azure 20 GiB -> Auto-fit 4/6/2 GiB with joint headroom),
// tight pools (Lightweight), ultra-tight pools (minimal bounds), and impossible hosts (fits=false).
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  ceilingProblems,
  DEFAULT_PRESETS,
  fitFactoryResourceProfile,
  presetEligibility,
  RESOURCE_BOUNDS,
  type FactoryResourceFitInput,
} from "@orbit-web/contracts";

describe("fitFactoryResourceProfile & presetEligibility", () => {
  test("selects full Developer preset natively on a large host (80 GiB pool)", () => {
    const input: FactoryResourceFitInput = {
      perEmployee: { cpuMillis: 8000, memoryMiB: 32768, deskStorageMiB: 40960, scratchStorageMiB: 40960, cacheStorageMiB: 20480 },
      storageBudgetMiB: 81920,
      committedStorageMiB: 0,
      cpuRoomMillis: 7500,
      memoryRoomMiB: 31744,
    };
    const fit = fitFactoryResourceProfile(input);
    assert.equal(fit.fits, true);
    assert.equal(fit.isFullDeveloper, true);
    assert.equal(fit.isLightweightOrSmaller, false);
    assert.equal(fit.profile.presetId, "developer");
    assert.equal(fit.profile.deskStorageMiB, 20480);
    assert.equal(fit.profile.scratchStorageMiB, 10240);
    assert.equal(fit.profile.cacheStorageMiB, 5120);
    assert.deepEqual(ceilingProblems(fit.profile, input.perEmployee), []);
  });

  test("auto-fits cleanly on Azure 20 GiB XFS pool (18,374 MiB usable; perEmployee 9187/9187/4593) while keeping joint headroom", () => {
    const input: FactoryResourceFitInput = {
      perEmployee: { cpuMillis: 4700, memoryMiB: 24474, deskStorageMiB: 9187, scratchStorageMiB: 9187, cacheStorageMiB: 4593 },
      storageBudgetMiB: 18374,
      committedStorageMiB: 0,
      cpuRoomMillis: 4200,
      memoryRoomMiB: 23450,
    };
    const fit = fitFactoryResourceProfile(input);
    assert.equal(fit.fits, true);
    assert.equal(fit.isFullDeveloper, false);
    assert.equal(fit.isLightweightOrSmaller, false);
    assert.equal(fit.profile.presetId, null);
    assert.equal(fit.profile.deskStorageMiB, 4096);
    assert.equal(fit.profile.scratchStorageMiB, 6144);
    assert.equal(fit.profile.cacheStorageMiB, 2048);
    assert.deepEqual(ceilingProblems(fit.profile, input.perEmployee), []);
    // Joint admission invariant: desk + cache + scratch leaves room for runs and other employees!
    assert.ok(fit.profile.deskStorageMiB + fit.profile.cacheStorageMiB + fit.profile.scratchStorageMiB <= input.storageBudgetMiB);

    // Lightweight fits; Research / Developer / Build-Test accurately report host limits.
    const light = presetEligibility(DEFAULT_PRESETS.find((p) => p.id === "lightweight")!.profile, input);
    const research = presetEligibility(DEFAULT_PRESETS.find((p) => p.id === "research")!.profile, input);
    const dev = presetEligibility(DEFAULT_PRESETS.find((p) => p.id === "developer")!.profile, input);
    const build = presetEligibility(DEFAULT_PRESETS.find((p) => p.id === "build-test")!.profile, input);
    assert.equal(light.fits, true);
    assert.equal(research.fits, false);
    assert.match(research.reason ?? "", /desk/i);
    assert.equal(dev.fits, false);
    assert.match(dev.reason ?? "", /20 GiB desk/i);
    assert.equal(build.fits, false);
  });

  test("falls back to Lightweight on tight storage (1,200 MiB remaining) and minimal bounds on ultra-tight (600 MiB)", () => {
    const tight: FactoryResourceFitInput = {
      perEmployee: { cpuMillis: 2000, memoryMiB: 4096, deskStorageMiB: 600, scratchStorageMiB: 600, cacheStorageMiB: 300 },
      storageBudgetMiB: 1200,
      committedStorageMiB: 0,
    };
    const tightFit = fitFactoryResourceProfile(tight);
    assert.equal(tightFit.fits, true);
    assert.equal(tightFit.isLightweightOrSmaller, true);
    assert.equal(tightFit.profile.presetId, "lightweight");
    assert.equal(tightFit.profile.deskStorageMiB, 400);
    assert.equal(tightFit.profile.scratchStorageMiB, 500);
    assert.equal(tightFit.profile.cacheStorageMiB, 100);

    const ultraTight: FactoryResourceFitInput = {
      perEmployee: { cpuMillis: 2000, memoryMiB: 4096, deskStorageMiB: 300, scratchStorageMiB: 300, cacheStorageMiB: 150 },
      storageBudgetMiB: 600,
      committedStorageMiB: 0,
    };
    const ultraFit = fitFactoryResourceProfile(ultraTight);
    assert.equal(ultraFit.fits, true);
    assert.equal(ultraFit.profile.deskStorageMiB, RESOURCE_BOUNDS.deskStorageMiB.min);
    assert.equal(ultraFit.profile.scratchStorageMiB, RESOURCE_BOUNDS.scratchStorageMiB.min);
    assert.equal(ultraFit.profile.cacheStorageMiB, 0);
  });

  test("reports fits=false on impossible storage (< 512 MiB) instead of fabricating an invalid profile", () => {
    const impossible: FactoryResourceFitInput = {
      perEmployee: { cpuMillis: 2000, memoryMiB: 4096, deskStorageMiB: 256, scratchStorageMiB: 256, cacheStorageMiB: 0 },
      storageBudgetMiB: 400,
      committedStorageMiB: 0,
    };
    const fit = fitFactoryResourceProfile(impossible);
    assert.equal(fit.fits, false);
  });

  test("accounts for alreadyCommittedMiB when editing an existing engineer so editing does not double-charge storage", () => {
    const editingInput: FactoryResourceFitInput = {
      perEmployee: { cpuMillis: 4000, memoryMiB: 8192, deskStorageMiB: 9187, scratchStorageMiB: 9187, cacheStorageMiB: 4593 },
      storageBudgetMiB: 18374,
      committedStorageMiB: 6144, // this engineer's own current 4 GiB desk + 2 GiB cache
      alreadyCommittedMiB: 6144,
    };
    const fit = fitFactoryResourceProfile(editingInput);
    assert.equal(fit.fits, true);
    assert.equal(fit.profile.deskStorageMiB, 4096);
    assert.equal(fit.profile.scratchStorageMiB, 6144);
    assert.equal(fit.profile.cacheStorageMiB, 2048);
  });
});
