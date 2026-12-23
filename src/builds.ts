import type {BuildSummary, CrashReport} from './AthomApi';
import type {BuildCrash} from './crashes';

export interface BuildFailure {
  build: number;
  error: string;
}

export interface BuildCrashes {
  crashes: BuildCrash[];
  searchedBuilds: number[];
  /** Builds whose entries could not be loaded, so the result is incomplete. */
  failures: BuildFailure[];
}

/**
 * Loads the crash entries of every build: the `crashes` counter of a build leaves out
 * diagnostic reports, so a build with 0 can still have them.
 */
export async function fetchBuildCrashes(
    builds: BuildSummary[],
    fetch: (buildId: number) => Promise<CrashReport[]>,
    concurrency = 5,
): Promise<BuildCrashes> {
  const perBuild: BuildCrash[][] = builds.map(() => []);
  const failures: BuildFailure[] = [];
  let next = 0;

  async function worker() {
    while (next < builds.length) {
      const index = next++;
      const build = builds[index];
      try {
        perBuild[index] = (await fetch(build.id)).map((crash) => ({...crash, buildId: build.id, version: build.version}));
      } catch (error) {
        failures.push({build: build.id, error: (error as Error).message});
      }
    }
  }

  await Promise.all(Array.from({length: Math.min(concurrency, builds.length)}, worker));
  failures.sort((a, b) => b.build - a.build);

  if (builds.length > 0 && failures.length === builds.length) {
    throw new Error(`Could not load any of ${builds.length} builds. Build ${failures[0].build}: ${failures[0].error}`);
  }

  return {
    crashes: perBuild.flat(),
    searchedBuilds: builds.map((build) => build.id).filter((id) => !failures.some((failure) => failure.build === id)),
    failures,
  };
}
