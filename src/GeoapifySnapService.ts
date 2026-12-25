import { aggregateTraceEdges, sampleTrace, type ITrackMatchService, type TrackMatchOptions, type TraceEdge } from 'places-shared/services';
import type { Coordinate } from 'places-shared/geo';
import { shape, arrayOf, optional, isRecord } from "places-shared/utils";
import { loggedRequestUrl as requestUrl } from "places-shared/utils";
import { IPlaceExtensionSettings } from "places-shared/settings";
import { responseJson, isPosition, ISnapService, SnapRequest, SnapResult, toMatchedGeometry, executeRateLimited, formatProviderApiError, formatProviderResponseShapeError, mapTravelMode, toSnappedPoint, type SnapOptionSupport, shouldSendTimestamps } from "places-shared/services";
import { geoapifyRateLimits } from "./GeoapifyRateLimits";

import { geoapifyLegs, GEOAPIFY_MODES } from 'places-geoapify/core';
export { GEOAPIFY_MODES };

const matchedFeature = shape({
  geometry: optional(isRecord),
  properties: optional(shape({ waypoints: optional(arrayOf(shape({ location: optional(isPosition) }))) })),
});

export class GeoapifySnapService implements ISnapService, ITrackMatchService {
  readonly providerId = 'geoapify';
  readonly displayName = 'Geoapify';

  isAvailable(): boolean { return Boolean(this.extensionSettings.apiKey); }

  constructor(private extensionSettings: IPlaceExtensionSettings) {}

  getProviderName(): string {
    return "geoapify";
  }

  getOptionSupport(): SnapOptionSupport {
    return { timestamps: true };
  }

  getMaxPointCount(): number {
    return 1000;
  }

  private async match(request: SnapRequest) {
    const maxPointCount = this.getMaxPointCount();

    if (request.points.length > maxPointCount) {
      throw new Error(`Geoapify map matching accepts at most ${maxPointCount} points; this track has ${request.points.length}. Simplify or split the track before snapping.`);
    }

    const sendTimes = shouldSendTimestamps(request);
    // The Map Matching API has no per-point radius parameter; request.radiusMeters is ignored.
    const response = await executeRateLimited(geoapifyRateLimits, "snap", () => requestUrl({
      url: `https://api.geoapify.com/v1/mapmatching?apiKey=${this.extensionSettings.apiKey}`,
      method: "POST",
      contentType: "application/json",
      body: JSON.stringify({
        mode: mapTravelMode(request.mode, GEOAPIFY_MODES),
        waypoints: request.points.map((point) => ({
          location: [point.longitude, point.latitude],
          ...(sendTimes && point.time ? { timestamp: point.time.toISOString() } : {}),
        })),
      }),
      throw: false,
    }));

    if (response.status >= 400) {
      throw new Error(formatProviderApiError({
        provider: "Geoapify",
        operation: "map matching",
        status: response.status,
        json: response.json,
        text: response.text,
        requestSummary: `${request.mode}, ${request.points.length} points`,
      }));
    }

    const collection = responseJson(response, shape({ features: optional(arrayOf(matchedFeature)) }));
    const feature = collection.features?.[0];
    return { feature, response };
  }

  async matchTrack(points: Coordinate[], options: TrackMatchOptions) {
    if (points.length < 2) return aggregateTraceEdges([], this.providerId);
    const mode = options.costing === 'auto' ? 'drive' : options.costing === 'bicycle' ? 'bike' : 'walk';
    const { feature } = await this.match({ points: sampleTrace(points, this.getMaxPointCount()), mode, units: "metric" });
    const properties: unknown = feature?.properties;
    const { coordinates, steps } = geoapifyLegs(feature?.geometry?.coordinates, isRecord(properties) ? properties.legs : undefined);
    const edges: TraceEdge[] = steps.map(step => ({
      names: step.name ? [step.name] : [], lengthKm: (step.distance ?? 0) / 1000,
      surface: step.surface, roadClass: step.road_class, beginShapeIndex: step.from, endShapeIndex: step.to,
    }));

    return aggregateTraceEdges(edges, this.providerId, coordinates.length, toMatchedGeometry(coordinates));
  }

  async snapPoints(request: SnapRequest): Promise<SnapResult> {
    const { feature, response } = await this.match(request);
    const waypoints = feature?.properties?.waypoints;

    if (!Array.isArray(waypoints) || waypoints.length !== request.points.length) {
      throw new Error(formatProviderResponseShapeError({
        provider: "Geoapify",
        operation: "map matching",
        expected: "matched waypoints",
        expectedCount: request.points.length,
        receivedCount: Array.isArray(waypoints) ? waypoints.length : 0,
        json: response.json,
        text: response.text,
        requestSummary: `${request.mode}, ${request.points.length} points`,
      }));
    }

    return {
      points: waypoints.map((waypoint, index) => toSnappedPoint(waypoint?.location, request.points[index])),
      geometry: toMatchedGeometry(feature?.geometry?.coordinates),
    };
  }
}
