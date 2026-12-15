import { describe, expect, test, vi } from 'vitest';

import { ConfigurationOpenSeamScope } from '../src/configuration/configuration-kernel-emitter.js';
import type { DiContainerChainFacts } from '../src/di/container-chain.js';
import {
  registrationHidingOpenSeamsForContainer,
  registrationHidingOpenSeamsForContainers,
  registrationOpenPressureFacts,
} from '../src/di/registration-open-pressure.js';
import {
  DiRegistrationOpenSeamScope,
  type DiWorldConstructionEmission,
} from '../src/di/world-construction.js';
import type {
  IdentityHandle,
  OpenSeamHandle,
} from '../src/kernel/handles.js';
import {
  OpenSeam,
  OpenSeamReasonKind,
} from '../src/kernel/open-seam.js';
import { KernelVocabulary } from '../src/kernel/vocabulary.js';

describe('registration open pressure', () => {
  test('retains a known receiving container when admission materialization has no operation', () => {
    const app = identity('app');
    const sibling = identity('sibling');
    const seam = registrationSeam('missing-admission');
    const world = worldWithScopes([
      new DiRegistrationOpenSeamScope(seam, null, app),
    ]);

    expect(registrationOpenPressureFacts(world, [])).toMatchObject([{
      seam,
      operation: null,
      containerIdentityHandles: [app],
    }]);
    expect(selectForContainer(world, [], app)).toEqual([seam]);
    expect(selectForContainer(world, [], sibling)).toEqual([]);
  });

  test('keeps finite configuration pressure on every candidate container but not a sibling', () => {
    const first = identity('first');
    const second = identity('second');
    const sibling = identity('sibling');
    const seam = registrationSeam('multi-container');
    const scopes = [new ConfigurationOpenSeamScope(seam, [first, second])];
    const world = worldWithScopes([]);

    expect(registrationOpenPressureFacts(world, scopes)).toMatchObject([{
      seam,
      operation: null,
      containerIdentityHandles: [first, second],
    }]);
    expect(selectForContainer(world, scopes, first)).toEqual([seam]);
    expect(selectForContainer(world, scopes, second)).toEqual([seam]);
    expect(selectForContainer(world, scopes, sibling)).toEqual([]);
  });

  test('reads pressure once across consulting chains without admitting unknown or unrelated loci', () => {
    const first = identity('first');
    const second = identity('second');
    const parent = identity('parent');
    const sibling = identity('sibling');
    const shared = registrationSeam('shared');
    const local = registrationSeam('second-only');
    const unrelated = registrationSeam('unrelated');
    const unknown = registrationSeam('unknown');
    const readScopes = vi.fn(() => [
      new DiRegistrationOpenSeamScope(shared, null, parent),
      new DiRegistrationOpenSeamScope(unrelated, null, sibling),
      new DiRegistrationOpenSeamScope(unknown, null),
    ]);
    const world = {
      get registrationOpenSeamScopes(): readonly DiRegistrationOpenSeamScope[] { return readScopes(); },
    } as DiWorldConstructionEmission;
    const scopes = [
      new ConfigurationOpenSeamScope(local, [second, sibling]),
      new ConfigurationOpenSeamScope(shared, [first]),
    ];
    const chainFacts = {
      containerChainIdentityHandles: (handle: IdentityHandle): readonly IdentityHandle[] => [handle, parent],
    } as DiContainerChainFacts;
    const select = (handles: IdentityHandle[]) =>
      registrationHidingOpenSeamsForContainers(world, scopes, chainFacts, handles, () => true);

    expect(select([])).toEqual([]);
    expect(select([first, second])).toEqual([shared, local]);
    expect(readScopes).toHaveBeenCalledTimes(1);
    expect(select([first])).toEqual([shared]);
    expect(select([second])).toEqual([shared, local]);
    expect(registrationHidingOpenSeamsForContainers(world, scopes, chainFacts, [first, second], () => false))
      .toEqual([]);
    // Only the explicit unscoped query sees a seam whose receiving container is unknown.
    expect(registrationHidingOpenSeamsForContainer(world, scopes, chainFacts, null, () => true))
      .toEqual([shared, unrelated, unknown, local]);
  });
});

function selectForContainer(
  world: DiWorldConstructionEmission,
  scopes: readonly ConfigurationOpenSeamScope[],
  container: IdentityHandle,
): readonly OpenSeam[] {
  const chainFacts = {
    containerChainIdentityHandles: (identityHandle: IdentityHandle) => [identityHandle],
  } as unknown as DiContainerChainFacts;
  return registrationHidingOpenSeamsForContainer(
    world,
    scopes,
    chainFacts,
    container,
    () => true,
  );
}

function worldWithScopes(
  scopes: readonly DiRegistrationOpenSeamScope[],
): DiWorldConstructionEmission {
  return { registrationOpenSeamScopes: scopes } as DiWorldConstructionEmission;
}

function registrationSeam(local: string): OpenSeam {
  return new OpenSeam(
    `open:${local}` as OpenSeamHandle,
    KernelVocabulary.Di.OpenRegistrationSpending.key,
    `Open registration pressure for ${local}.`,
    null,
    null,
    [OpenSeamReasonKind.DiRegistrationAdmissionOpen],
  );
}

function identity(local: string): IdentityHandle {
  return `identity:${local}` as IdentityHandle;
}
