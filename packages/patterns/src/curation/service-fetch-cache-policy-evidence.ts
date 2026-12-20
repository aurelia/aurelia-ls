import { serviceFetchCachePolicyAdmission } from './admission-records.js';
import type { PatternEvidenceProfile } from './evidence-review.js';

export const serviceFetchCachePolicyEvidenceProfile: PatternEvidenceProfile = {
  admission: serviceFetchCachePolicyAdmission,
  documents: [
    {
      relativePath: 'aurelia-packages/fetch-client/response-types.md',
      role: 'primary-grounding',
      curationNote: 'Grounds reading the response body and checking the status. The per-state freshness window is application policy.'
    },
    {
      relativePath: 'aurelia-packages/fetch-client/setting-up.md',
      role: 'primary-grounding',
      curationNote: 'Grounds fetch-client configuration and client registration.'
    },
    {
      relativePath: 'essentials/dependency-injection.md',
      role: 'primary-grounding',
      curationNote: 'Grounds the service lifetime and the DI interface token.'
    }
  ],
  requiredEvidence: [
    { key: 'JSON response handling', signalNames: ['json-response'] },
    { key: 'fetch client', signalNames: ['http-client'] },
    { key: 'service lifetime', signalNames: ['singleton-service'] }
  ],
  metadataDraft: {
    summary: 'Keep a short-lived copy of parsed project data in an injected service so a second visit does not need another request.',
    whenToUse: [
      'The endpoint tolerates a freshness window.',
      'Several visits ask for the same data.',
      'All visitors see the same data.'
    ],
    whenNotToUse: [
      'The request must always be live.',
      'The response contains editable draft state.',
      'The real need is retry, cancellation, or auth.'
    ],
    assumptions: [
      'The endpoint is safe to cache briefly.',
      'Each state has its own cache entry.',
      'Components only track render state.'
    ],
    handoffNotes: [
      'Cache the data, not the Response.',
      'Use injected state for editable or collaborative data.',
      'Account for every input that changes the result.'
    ]
  }
};
