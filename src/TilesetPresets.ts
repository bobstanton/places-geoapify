import { featureDetails, vectorTilePresets } from 'places-shared/overlay';
import type { IPlaceExtensionSettings } from 'places-shared/settings';

export function overlayPresets(settings: IPlaceExtensionSettings) {
  return vectorTilePresets({
    provider: 'geoapify',
    tileJson: () => 'https://maps.geoapify.com/v1/styles/osm-bright/data.json?apiKey=' + encodeURIComponent(settings.apiKey),
    attribution: '© <a href="https://www.geoapify.com/">Geoapify</a> © OpenMapTiles © OpenStreetMap contributors',
  }, [
    { id: 'buildings-geoapify', description: 'Building footprints', layers: [{ ...featureDetails('Building'), sourceLayer: 'building', layerType: 'fill', style: { fillColor: '#985849', fillOpacity: 0.38 } }] },
    { id: 'water-geoapify', description: 'Waterways and water bodies', layers: [{ sourceLayer: 'water', layerType: 'fill', style: { fillColor: '#308bd1', fillOpacity: 0.38 } }, { sourceLayer: 'waterway', layerType: 'line', style: { color: '#308bd1', width: 2 } }] },
    { id: 'boundaries-geoapify', description: 'Administrative boundaries', layers: [{ sourceLayer: 'boundary', layerType: 'line', style: { color: '#8548a4', width: 2 } }] },
    { id: 'landcover-geoapify', description: 'Land cover', layers: [{ sourceLayer: 'landcover', layerType: 'fill', style: { fillColor: '#399555', fillOpacity: 0.38 } }] },
    { id: 'landuse-geoapify', description: 'Land use', layers: [{ sourceLayer: 'landuse', layerType: 'fill', style: { fillColor: '#b99141', fillOpacity: 0.38 } }] },
    { id: 'pois-geoapify', description: 'Points of interest', layers: [{ sourceLayer: 'poi', layerType: 'circle', ...featureDetails('Point of interest'), hoverStyle: { circleRadius: 7 }, style: { color: '#7a3ca3', circleRadius: 4, strokeColor: '#fff', strokeWidth: 1 } }] },
    { id: 'parks-geoapify', description: 'Parks and protected areas', layers: [{ ...featureDetails('Park'), sourceLayer: 'park', layerType: 'fill', style: { fillColor: '#399555', fillOpacity: 0.38 } }] },
    { id: 'peaks-geoapify', description: 'Mountain peaks', layers: [{ sourceLayer: 'mountain_peak', layerType: 'symbol', filter: ['==', 'class', 'peak'], ...featureDetails('Peak', 'ele'), hoverStyle: { textSize: 15 }, symbolPlacement: 'point', textField: 'name', style: { textColor: '#433738', textHaloColor: '#fff', textHaloWidth: 1.5, textSize: 12 } }] },
  ]);
}
