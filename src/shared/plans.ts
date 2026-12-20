export type PlanId = 'free' | 'pro' | 'team';
export type BillingCycle = 'monthly' | 'annual';
export type SubscriptionStatus = 'free' | 'trialing' | 'active' | 'past_due' | 'canceled' | 'expired' | 'revoked';
export type BillingMode = 'sandbox' | 'live';

export interface PlanDefinition {
  id: PlanId;
  name: string;
  tagline: string;
  monthlyPriceUsd: number;
  annualPriceUsd: number;
  maxSavedStacks: number;
  dailyProbes: number;
  dailyFailoverTests: number;
  maxConcurrentJobs: number;
  maxFailoverHops: number;
  monthlyDiagrams: number;
  burstPerMinute: number;
  versionControl: boolean;
  teamWorkspaces: boolean;
  proExports: boolean;
  // OpenAI commercial controls (strictly separated: platform-funded vs customer BYOK)
  byokEnabled: boolean;
  maxOpenAIProjects: number;
  maxSavedOpenAIConfigs: number;
  platformOpenAIDailyRequests: number;
  platformOpenAIMonthlyBudgetUsd: number;
  openaiSdkExports: 'basic' | 'advanced';
  highlights: string[];
}

export const PLAN_MATRIX: Record<PlanId, PlanDefinition> = {
  free: {
    id: 'free',
    name: 'Free',
    tagline: 'For individual discovery and first stack prototypes',
    monthlyPriceUsd: 0,
    annualPriceUsd: 0,
    maxSavedStacks: 1,
    dailyProbes: 10,
    dailyFailoverTests: 5,
    maxConcurrentJobs: 1,
    maxFailoverHops: 2,
    monthlyDiagrams: 2,
    burstPerMinute: 12,
    versionControl: false,
    teamWorkspaces: false,
    proExports: false,
    byokEnabled: true,
    maxOpenAIProjects: 1,
    maxSavedOpenAIConfigs: 2,
    platformOpenAIDailyRequests: 5,
    platformOpenAIMonthlyBudgetUsd: 0.25,
    openaiSdkExports: 'basic',
    highlights: [
      'Full awesome-free-ai-apis directory & search',
      '1 cloud-saved stack & 1 OpenAI BYOK project',
      '5 platform-funded OpenAI demo requests / day',
      '10 live endpoint health probes / day',
      '5 failover test runs / day (max 2 hops)',
      'Basic .env & cURL configuration exports',
      '2 Nano Banana 3 diagram previews / month'
    ]
  },
  pro: {
    id: 'pro',
    name: 'Pro',
    tagline: 'For independent engineers running resilient multi-provider stacks',
    monthlyPriceUsd: 12,
    annualPriceUsd: 120,
    maxSavedStacks: 1000,
    dailyProbes: 250,
    dailyFailoverTests: 100,
    maxConcurrentJobs: 2,
    maxFailoverHops: 5,
    monthlyDiagrams: 10,
    burstPerMinute: 30,
    versionControl: true,
    teamWorkspaces: false,
    proExports: true,
    byokEnabled: true,
    maxOpenAIProjects: 10,
    maxSavedOpenAIConfigs: 25,
    platformOpenAIDailyRequests: 100,
    platformOpenAIMonthlyBudgetUsd: 5.0,
    openaiSdkExports: 'advanced',
    highlights: [
      'Unlimited saved stacks with cross-device cloud sync',
      'Up to 10 OpenAI BYOK projects & 25 saved configurations',
      '100 metered platform-funded OpenAI requests / day',
      'Stack version control with diffs and rollback',
      '250 health probes / day & provider change alerts',
      '100 failover tests / day (up to 5 hops)',
      'Python, TypeScript, Cursor & Claude Code exports',
      '10 Nano Banana 3 layered SVG diagrams / month'
    ]
  },
  team: {
    id: 'team',
    name: 'Team',
    tagline: 'For engineering teams sharing stacks, libraries, and diagrams',
    monthlyPriceUsd: 29,
    annualPriceUsd: 290,
    maxSavedStacks: 5000,
    dailyProbes: 1000,
    dailyFailoverTests: 500,
    maxConcurrentJobs: 5,
    maxFailoverHops: 10,
    monthlyDiagrams: 40,
    burstPerMinute: 60,
    versionControl: true,
    teamWorkspaces: true,
    proExports: true,
    byokEnabled: true,
    maxOpenAIProjects: 50,
    maxSavedOpenAIConfigs: 200,
    platformOpenAIDailyRequests: 500,
    platformOpenAIMonthlyBudgetUsd: 25.0,
    openaiSdkExports: 'advanced',
    highlights: [
      'Everything in Pro plus shared team workspaces',
      'Up to 50 OpenAI BYOK projects & shared configurations',
      '500 metered platform-funded OpenAI requests / day',
      'Shared stack libraries & collaborative diagrams',
      '1,000 health probes / day & priority support queue',
      '500 failover tests / day (up to 10 hops)',
      'Workspace role permissions & audit attribution',
      '40 Nano Banana 3 layered SVG diagrams / month'
    ]
  }
};

export function getPlanDefinition(plan: PlanId): PlanDefinition {
  return PLAN_MATRIX[plan] ?? PLAN_MATRIX.free;
}
