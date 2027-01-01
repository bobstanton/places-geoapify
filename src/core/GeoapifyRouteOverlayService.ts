import { travelMatrixOverlay, responseJson } from "places-shared/services";
import type { UnitsSystem } from 'places-shared/units';
import { shape, arrayOf, isFiniteNumber, isRecord, logger } from "places-shared/utils";
import type * as GeoJSON from "geojson";
import type { RouteLegMetricInput, ProviderSettings, RouteHttpClient } from "places-shared/services";
import { geoapifyLegs } from './GeoapifyLegs';
import { roadConditionSpan, buildRouteConditionFeatures } from 'places-shared/services';
import { geoapifyRateLimits } from "./GeoapifyRateLimits";
import { type DirectionsOverlayRequest, type IsochroneOverlayRequest, type RouteOverlayCapabilities, type RouteOverlayService, type RouteTravelMode, appendDirectionsRouteFeatures, buildDirectionsRouteFeature, formatRouteDistance, assertProviderApiKey, buildRouteLegMetrics, decorateIsochroneFeatureProperties, executeRateLimited, formatIsochroneFeatureName, formatProviderApiError, getIsochroneStyleColor, mapTravelMode } from "places-shared/services";
export const GEOAPIFY_MODES = { walk: "walk", bike: "bicycle", drive: "drive" } as const;

function parseFeatureCollection(value: unknown): GeoJSON.FeatureCollection {
  if (typeof value !== 'object' || value === null || !('type' in value) || value.type !== 'FeatureCollection' || !('features' in value)) {
    throw new Error('Geoapify returned an invalid GeoJSON feature collection');
  }

  const features: unknown = value.features;

  if (!Array.isArray(features)) {
    throw new Error('Geoapify returned an invalid GeoJSON feature collection');
  }

  const validFeatures = features.filter((feature: unknown): feature is GeoJSON.Feature =>
    typeof feature === 'object' && feature !== null && 'type' in feature && feature.type === 'Feature' && 'geometry' in feature
  );

  if (validFeatures.length !== features.length) {
    throw new Error('Geoapify returned an invalid GeoJSON feature');
  }

  return { type: 'FeatureCollection', features: validFeatures };
}

export class GeoapifyRouteOverlayService implements RouteOverlayService {
  constructor(private extensionSettings: ProviderSettings, private readonly http: RouteHttpClient) {}

  getProviderName(): string {
    return "geoapify";
  }

  getCapabilities(): RouteOverlayCapabilities {
    return {
      matrix: true, routeOptimization: false,
      routeElevation: true,
      routeConditions: ['surface', 'waytype'],
      distanceIsochrones: true,
      polygonIsochrones: true,
      trafficIsochrones: true,
      trafficDirections: true,
    };
  }

  async getDirectionsOverlay(request: DirectionsOverlayRequest): Promise<GeoJSON.FeatureCollection> {
    assertProviderApiKey(this.extensionSettings.apiKey, "Geoapify");
    if (request.matrix) return travelMatrixOverlay(request, async points => {
      const [source, ...targets] = points.map(point => ({ location: [point.longitude, point.latitude] }));
      const response = await executeRateLimited(geoapifyRateLimits, "matrix", () => this.http({
        url: `https://api.geoapify.com/v1/routematrix?apiKey=${encodeURIComponent(this.extensionSettings.apiKey ?? "")}`,
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sources: [source], targets, mode: mapTravelMode(request.mode, GEOAPIFY_MODES) }),
      }));
      if (response.status >= 400) throw new Error(formatProviderApiError({ provider: "Geoapify", operation: "matrix", status: response.status, json: response.json, text: response.text }));
      const row = responseJson(response, shape({ sources_to_targets: arrayOf(arrayOf(shape({ time: isFiniteNumber, distance: isFiniteNumber }))) })).sources_to_targets[0];
      return { durations: [row.map(cell => cell.time)], distances: [row.map(cell => cell.distance)] };
    });

    if (request.optimize) {
      throw new Error("The Geoapify directions overlay does not support waypoint optimization.");
    }

    const features: GeoJSON.Feature[] = [];

    for (let index = 0; index < request.routes.length; index++) {
      const route = request.routes[index];

      if (route.length < 2) continue;

      const params = new URLSearchParams({
        ...(request.colorBy ? { details: request.colorBy === 'grade' ? 'elevation' : 'route_details' } : {}),
        waypoints: route.map((point) => `${point.latitude},${point.longitude}`).join("|"),
        mode: mapTravelMode(request.mode, GEOAPIFY_MODES),
        ...(request.traffic && request.mode === "drive" ? { traffic: "approximated" } : {}),
        apiKey: this.extensionSettings.apiKey,
      });

      const response = await executeRateLimited(geoapifyRateLimits, "directions", () => this.http({ url: `https://api.geoapify.com/v1/routing?${String(params)}` }));

      if (response.status >= 400) {
        throw new Error(formatProviderApiError({
          provider: "Geoapify",
          operation: "routing",
          status: response.status,
          json: response.json,
          text: response.text,
          requestSummary: `${request.mode}, ${route.length} waypoint${route.length === 1 ? "" : "s"}`,
        }));
      }

      const collection = parseFeatureCollection(response.json);

      for (const feature of collection.features ?? []) {
        const routeFeature = this.decorateRouteFeature(feature, route, index, request);

        const kind = request.colorBy;
        const geometry = feature.geometry;
        const conditions: GeoJSON.Feature[] = [];

        if (kind && (geometry.type === 'MultiLineString' || geometry.type === 'LineString')) {
          const { coordinates, steps } = geoapifyLegs(geometry.coordinates, feature.properties?.legs);

          if (coordinates.length >= 2) routeFeature.geometry = { type: 'LineString', coordinates };
          if (kind === 'surface' || kind === 'waytype') {
            const spans = steps.map(step => roadConditionSpan(kind, step.from, step.to, kind === 'surface' ? step.surface : step.road_class));

            conditions.push(...buildRouteConditionFeatures(routeFeature, kind, spans));
          }
        }
        await appendDirectionsRouteFeatures(features, routeFeature, request, conditions);
      }
    }

    return { type: "FeatureCollection", features };
  }

  async getIsochroneOverlay(request: IsochroneOverlayRequest): Promise<GeoJSON.FeatureCollection> {
    assertProviderApiKey(this.extensionSettings.apiKey, "Geoapify");
    const features: GeoJSON.Feature[] = [];

    for (const center of request.centers) {
      for (let index = 0; index < request.ranges.length; index++) {
        const range = request.ranges[index];
        const params = new URLSearchParams({
          lat: String(center.latitude),
          lon: String(center.longitude),
          mode: mapTravelMode(request.mode, GEOAPIFY_MODES),
          type: request.rangeType === "time" ? "time" : "distance",
          range: request.rangeType === "time" ? String(range * 60) : String(range),
          ...(request.traffic && request.mode === "drive" ? { traffic: "approximated" } : {}),
          apiKey: this.extensionSettings.apiKey,
        });

        const response = await executeRateLimited(geoapifyRateLimits, "isochrones", () => this.http({ url: `https://api.geoapify.com/v1/isoline?${String(params)}` }));

        if (response.status >= 400) {
          throw new Error(formatProviderApiError({
            provider: "Geoapify",
            operation: "isoline",
            status: response.status,
            json: response.json,
            text: response.text,
            requestSummary: `${request.mode}, ${request.rangeType} range ${range}`,
          }));
        }

        const collection = parseFeatureCollection(response.json);

        for (const feature of collection.features ?? []) {
          features.push(this.decorateIsochroneFeature(feature, request.name ?? center.name, request.mode, request.rangeType, range, index, request.style, request.units));
        }
      }
    }

    return { type: "FeatureCollection", features };
  }

  private decorateRouteFeature(feature: GeoJSON.Feature, route: DirectionsOverlayRequest['routes'][number], index: number, request: DirectionsOverlayRequest) {
    const properties = feature.properties ?? {};
    const decorated = buildDirectionsRouteFeature({
      request, provider: 'geoapify', routeIndex: index, route, optimized: false,
      geometry: feature.geometry,
      distanceMeters: Number(properties.distance ?? 0),
      durationSeconds: Number(properties.time ?? 0),
      legs: buildRouteLegMetrics(route, extractGeoapifyLegMetrics(properties), request.units),
    });

    return { ...feature, ...decorated, properties: { ...properties, ...decorated.properties } };
  }

  private decorateIsochroneFeature(feature: GeoJSON.Feature, centerName: string | undefined, mode: RouteTravelMode, rangeType: IsochroneOverlayRequest["rangeType"], range: number, index: number, style: IsochroneOverlayRequest["style"], units: UnitsSystem): GeoJSON.Feature {
    const color = getIsochroneStyleColor(index, style);

    return {
      ...feature,
      properties: decorateIsochroneFeatureProperties({
        ...(feature.properties ?? {}),
        name: formatIsochroneFeatureName(centerName, mode, rangeType === "time" ? `${range} min` : formatRouteDistance(range, units)),
        provider: "geoapify",
        metric: rangeType,
        contour: range,
      }, color, { ...style, fillOpacity: style?.fillOpacity ?? Math.max(0.08, 0.28 - index * 0.04) }),
    };
  }
}

function extractGeoapifyLegMetrics(properties: GeoJSON.GeoJsonProperties): RouteLegMetricInput[] {
  const legs: unknown = properties?.legs;

  if (!Array.isArray(legs)) {
    logger.scope("Geoapify").debug("Routing response had no legs[] array", { propertyKeys: properties ? Object.keys(properties) : [] });

    return [];
  }

  return legs.map((leg) => {
    const value = isRecord(leg) ? leg : {};

    if (value.distance === undefined || value.time === undefined) {
      logger.scope("Geoapify").debug("Routing leg missing expected distance/time fields", { legKeys: Object.keys(value) });
    }

    return {
      distanceMeters: Number(value.distance ?? 0),
      durationSeconds: Number(value.time ?? 0),
    };
  });
}
