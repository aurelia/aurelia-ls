import type { AureliaPatternExample } from '../pattern-contract.js';

export const serviceFetchCachePolicyPattern: AureliaPatternExample = {
  patternId: 'service.fetch-cache-policy',
  title: 'Fetch-client cache policy service',
  guidance: {
    summary: 'Keep a short-lived copy of parsed project data in an injected service so a second visit does not need another request.',
    whenToUse: [
      'The endpoint is read-oriented and tolerates a short freshness window.',
      'Several components or route visits ask for the same data.',
      'The data is public, with the same result for every visitor.'
    ],
    whenNotToUse: [
      'Results depend on the signed-in user, tenant or locale, or must always be fresh.',
      'The response contains user-entered draft state that belongs in an injected feature service.',
      'The real need is retry, cancellation, authentication, or per-request options.'
    ]
  },
  source: {
    files: [
      {
        path: 'cached-projects-service.ts',
        language: 'ts',
        contents: `import { DI, resolve } from 'aurelia';
import { IHttpClient } from '@aurelia/fetch-client';

export interface ProjectSummary {
  id: string;
  name: string;
  updatedAt: string;
}

export class CachedProjectsService {
  private readonly http = resolve(IHttpClient);
  private readonly cacheTime = 60_000;
  private readonly cache = new Map<string, { projects: ProjectSummary[]; expiresAt: number }>();
  private readonly pending = new Map<string, Promise<ProjectSummary[]>>();

  async listProjects(state: 'active' | 'archived' = 'active'): Promise<ProjectSummary[]> {
    const cached = this.cache.get(state);
    if (cached && Date.now() < cached.expiresAt) {
      return cached.projects.map(project => ({ ...project }));
    }

    let request = this.pending.get(state);
    if (!request) {
      request = this.fetchProjects(state).finally(() => this.pending.delete(state));
      this.pending.set(state, request);
    }
    const projects = await request;
    return projects.map(project => ({ ...project }));
  }

  private async fetchProjects(state: string): Promise<ProjectSummary[]> {
    const response = await this.http.get('/api/projects?state=' + state);
    if (!response.ok) {
      throw new Error(\`Projects request failed: \${response.status}\`);
    }

    // Consume this response once, even when two views load together.
    const projects = await response.json() as ProjectSummary[];
    this.cache.set(state, { projects, expiresAt: Date.now() + this.cacheTime });
    return projects;
  }
}

export interface ICachedProjectsService extends CachedProjectsService {}

export const ICachedProjectsService = DI.createInterface<ICachedProjectsService>(
  'ICachedProjectsService',
  (x) => x.singleton(CachedProjectsService)
);
`
      },
      {
        path: 'cached-projects.ts',
        language: 'ts',
        contents: `import { resolve } from 'aurelia';
import { ICachedProjectsService, type ProjectSummary } from './cached-projects-service';

export class CachedProjects {
  private readonly projectsService = resolve(ICachedProjectsService);

  projects: ProjectSummary[] = [];
  isLoading = true;
  errorMessage = '';

  async binding(): Promise<void> {
    this.errorMessage = '';
    this.isLoading = true;
    try {
      this.projects = await this.projectsService.listProjects();
    } catch (error) {
      this.errorMessage = error instanceof Error ? error.message : 'Projects could not be loaded.';
    } finally {
      this.isLoading = false;
    }
  }
}
`
      },
      {
        path: 'cached-projects.html',
        language: 'html',
        contents: `<section>
  <h1>Projects</h1>

  <p if.bind="isLoading" role="status">Loading projects...</p>
  <p if.bind="errorMessage" role="alert">\${errorMessage}</p>

  <ul if.bind="!isLoading && !errorMessage">
    <li repeat.for="project of projects; key.bind: project.id">
      <strong>\${project.name}</strong>
      <span>Updated \${project.updatedAt}</span>
    </li>
  </ul>
</section>
`
      }
    ]
  },
  adaptation: {
    assumptions: [
      {
        summary: 'The cached endpoint is safe to reuse for a short, explicit freshness window.'
      },
      {
        summary: 'The API returns a flat list of project summaries for each state. Copies of those rows belong to the view.'
      },
      {
        summary: 'The singleton lives as long as the application. Neither cache entries nor pending reads are shared across applications.'
      }
    ],
    handoffNotes: [
      {
        summary: 'Cache the data, not the Response.',
        action: 'Read the body once in the service. Return fresh copies so an edit in one view cannot change another view.'
      },
      {
        summary: 'Use injected state for editable or collaborative data.',
        action: 'When users mutate the data locally, move draft and invalidation behavior into an injected feature service instead of relying on the HTTP cache.'
      },
      {
        summary: 'Account for every input that changes the result.',
        action: 'State is the only variable here. For personal data, isolate the service to a session and invalidate it when that session ends.'
      }
    ]
  },
  support: {
    refs: [
      {
        title: 'Fetch Client Response Types',
        url: 'https://docs.aurelia.io/aurelia-packages/fetch-client/response-types'
      },
      {
        title: 'Fetch Client Setup and Configuration',
        url: 'https://docs.aurelia.io/aurelia-packages/fetch-client/setting-up'
      },
      {
        title: 'Dependency Injection',
        url: 'https://docs.aurelia.io/essentials/dependency-injection'
      }
    ]
  }
};
