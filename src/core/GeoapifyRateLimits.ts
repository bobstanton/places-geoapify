import { ProviderRateLimitTracker } from "places-shared/services";

export const geoapifyRateLimits = new ProviderRateLimitTracker(0, "geoapify");
