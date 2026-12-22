import type { AnalyticsProfile } from "./analytics-profile.js";

export interface User {
  id: string;
  name: string;
  email: string;
  password: string;
  sessionIds?: string[];
  analyticsProfiles?: AnalyticsProfile[];
  isAdmin: boolean;
  isEnabled: boolean;
  pipelineIds?: string[];
  createdAt: Date;
  updatedAt: Date;
}

export interface SafeUser {
  id: string;
  name: string;
  email: string;
  isAdmin: boolean;
  isEnabled: boolean;
  pipelineIds?: string[];
  createdAt: Date;
  updatedAt: Date;
}

export function toSafeUser(user: User): SafeUser {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    isAdmin: user.isAdmin,
    isEnabled: user.isEnabled,
    pipelineIds: user.pipelineIds ?? [],
    createdAt: user.createdAt,
    updatedAt: user.updatedAt,
  };
}
