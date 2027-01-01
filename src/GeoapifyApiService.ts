import { buildGeoapifySearchUrl, getUnknownArrayProperty, geoapifyPlace, geoapifyBoundingBox, geoapifyFeatureToPlace, isGeoapifyFeature, isGeoapifyReverseResult } from "places-geoapify/core";
export { formatGeoapifyAddress } from "places-geoapify/core";
import { loggedRequestUrl as requestUrl, redactUrl, parseCountryCodes } from "places-shared/utils";
import { Place } from "places-shared/place";
import { Coordinate, PlacesBoundingBox } from "places-shared/geo";
import { km } from "places-shared/units";
import { IPlaceExtensionSettings } from "places-shared/settings";
import { IPlacesService, lookupPlaceWithNearOrInQuery } from "places-shared/services";
import { executeRateLimited } from "places-shared/services";
import { geoapifyRateLimits } from "./GeoapifyRateLimits";
import { logger } from "places-shared/utils";
export class GeoapifyApiService implements IPlacesService {
  constructor(public extensionSettings: IPlaceExtensionSettings) {}

  async lookupPlace(query: string): Promise<Place[]> {
    if (!this.extensionSettings.apiKey) {
      return [];
    }

    return lookupPlaceWithNearOrInQuery(query, {
      search: (searchText, proximity) => this.executeSearch(searchText, proximity),
      geocodeLocation: async (location) => {
        const bounds = await this.geocodeLocationBounds(location);

        return bounds ? { bounds } : null;
      },
      searchInBounds: (searchText, bounds) => this.lookupPlaceInBounds(searchText, bounds),
      filterBoundedResults: true
    });
  }

  async lookupPlaceInBounds(query: string, bounds: PlacesBoundingBox): Promise<Place[]> {
    if (!query || query.trim().length === 0) {
      return [];
    }

    if (!this.extensionSettings.apiKey) {
      return [];
    }

    try {
      const codes = parseCountryCodes(this.extensionSettings.country, 'lower').filter(code => code !== 'none');
      const country = codes.join(',');
      const rectangle = `rect:${bounds.minLng},${bounds.minLat},${bounds.maxLng},${bounds.maxLat}`;
      const filter = `${rectangle}${country ? `|countrycode:${country}` : ''}`;
      const categories = /^category:\s*([a-z0-9_.]+(?:,[a-z0-9_.]+)*)$/i.exec(query.trim())?.[1];
      if (categories && country === "auto") throw new Error("Choose a two-letter country code or clear Country for Geoapify category searches.");
      const url = categories
        ? `https://api.geoapify.com/v2/places?${new URLSearchParams({ categories, filter: rectangle, apiKey: this.extensionSettings.apiKey })}`
        : buildGeoapifySearchUrl(query.trim(), this.extensionSettings.apiKey, { filter });

      logger.scope('Places').debug('[Geoapify] lookupPlaceInBounds URL:', redactUrl(url));

      const response = await executeRateLimited(geoapifyRateLimits, "geocoding", () => requestUrl({ url, throw: false }));

      if (response.status >= 400) {
        logger.scope('Places').error("Geoapify bounded search error:", response.status);

        return [];
      }

      const features = getUnknownArrayProperty(response.json, 'features');

      return features.filter(feature => !categories || !codes.length || (isGeoapifyFeature(feature) && codes.includes(feature.properties.country_code?.toLowerCase() ?? "")))
        .map((feature) => geoapifyFeatureToPlace(feature)).filter((place): place is Place => place !== null);
    } catch (error) {
      logger.scope('Places').error("Geoapify bounded search error:", error);

      throw error;
    }
  }

  private async geocodeLocationBounds(location: string): Promise<PlacesBoundingBox | null> {
    const url = buildGeoapifySearchUrl(location, this.extensionSettings.apiKey, { limit: 1, country: this.extensionSettings.country });
    const response = await executeRateLimited(geoapifyRateLimits, "geocoding", () => requestUrl({ url, throw: false }));

    if (response.status >= 400) {
      logger.scope('Places').error("Geoapify location geocode error:", response.status);

      return null;
    }

    const feature = getUnknownArrayProperty(response.json, 'features')[0];

    if (!isGeoapifyFeature(feature)) {
      return null;
    }

    const bounds = geoapifyBoundingBox(feature.bbox);

    if (bounds?.isValid()) {
      return bounds;
    }

    const coords = feature.geometry?.coordinates;

    if (!coords || coords.length < 2) {
      return null;
    }

    return PlacesBoundingBox.aroundPoint({ longitude: coords[0], latitude: coords[1] }, km(2));
  }

  private async executeSearch(searchText: string, proximityBias?: Coordinate): Promise<Place[]> {
    const url = buildGeoapifySearchUrl(searchText, this.extensionSettings.apiKey, { proximity: proximityBias, country: this.extensionSettings.country });

    const response = await executeRateLimited(geoapifyRateLimits, "geocoding", () => requestUrl({ url, throw: false }));

    if (response.status >= 400) {
      logger.scope('Places').error("Geoapify Geocoding API error:", response.status);

      return [];
    }

    const features = getUnknownArrayProperty(response.json, 'features');

    return features.map((feature) => geoapifyFeatureToPlace(feature)).filter((place): place is Place => place !== null);
  }

  async lookupPlaceByCoordinates(coordinate: Coordinate): Promise<Place[]> {
    if (!this.extensionSettings.apiKey) {
      return [];
    }

    try {
      const url = `https://api.geoapify.com/v1/geocode/reverse?lat=${coordinate.latitude}&lon=${coordinate.longitude}&apiKey=${this.extensionSettings.apiKey}&format=json&limit=10&type=amenity`;
      
      const response = await executeRateLimited(geoapifyRateLimits, "geocoding", () => requestUrl({ url, throw: false }));
      
      if (response.status >= 400) {
        logger.scope('Places').error("Geoapify reverse geocoding API error:", response.status);

        return [];
      }
      
      const results = getUnknownArrayProperty(response.json, 'results');

      if (results.length > 0) {
        return results.map((result): Place | null => {
          if (!isGeoapifyReverseResult(result)) {
            return null;
          }

          const props = result;

          return {
            ...geoapifyPlace(props, result.lat ?? coordinate.latitude, result.lon ?? coordinate.longitude),
            state: typeof props.state === 'string' ? props.state : (typeof props.county === 'string' ? props.county : (typeof props.state_district === 'string' ? props.state_district : "")),
          };
        }).filter((place: Place | null): place is Place => {
          return place !== null && !place.name.includes("Unnamed Location") && place.name.trim() !== "";
        });
      }
      
      return [];
    } catch (error) {
      logger.scope('Places').error("Geoapify reverse geocoding error:", error);

      throw error;
    }
  }
}
