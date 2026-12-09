import React, { useCallback, useState } from 'react';
import { useMapsLibrary } from '@vis.gl/react-google-maps';
import { Loader2, MapPin, Search, X } from 'lucide-react';
import { useAutocompleteSuggestions } from './useAutocompleteSuggestions';
import { apiRequest } from '../../services/api';

interface DestinationSearchInputProps {
  origin?: { lat: number; lng: number } | null;
  value: string;
  onChange: (value: string) => void;
  onDestinationResolved: (dest: { label: string; lat: number; lng: number }) => void;
  onClearDestination: () => void;
}

export function DestinationSearchInput({
  origin,
  value,
  onChange,
  onDestinationResolved,
  onClearDestination,
}: DestinationSearchInputProps) {
  const placesLib = useMapsLibrary('places');
  const geocodingLib = useMapsLibrary('geocoding');
  const [focused, setFocused] = useState(false);
  const [geocoding, setGeocoding] = useState(false);
  const [geoError, setGeoError] = useState<string | null>(null);

  const { suggestions, isLoading, error, retry, resetSession } = useAutocompleteSuggestions(
    value,
    origin
  );

  const handleSelectSuggestion = useCallback(
    async (suggestion: google.maps.places.AutocompleteSuggestion) => {
      if (!placesLib || !suggestion.placePrediction) return;
      const place = suggestion.placePrediction.toPlace();
      setGeoError(null);
      try {
        await place.fetchFields({
          fields: ['displayName', 'formattedAddress', 'location'],
        });
        if (place.location) {
          const lat = place.location.lat();
          const lng = place.location.lng();
          const label = place.displayName || place.formattedAddress || value;
          onChange(label);
          onDestinationResolved({ label, lat, lng });
          resetSession();
          setFocused(false);
        }
      } catch (err) {
        console.error('Place fetchFields error:', err);
        setGeoError('Unable to load selected place coordinates.');
      }
    },
    [placesLib, value, onChange, onDestinationResolved, resetSession]
  );

  // Manual address search using browser Geocoding JS library first (referrer-restricted key),
  // falling back to server proxy only if JS Geocoder is not yet initialized.
  const handleManualSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = value.trim();
    if (trimmed.length < 2) return;
    setGeocoding(true);
    setGeoError(null);
    try {
      if (geocodingLib?.Geocoder) {
        const geocoder = new geocodingLib.Geocoder();
        const geoRes = await geocoder.geocode({ address: trimmed });
        const top = geoRes.results?.[0];
        if (!top?.geometry?.location) {
          throw new Error('No matching destination found. Try a street address or landmark.');
        }
        const label = top.formatted_address || trimmed;
        const lat = top.geometry.location.lat();
        const lng = top.geometry.location.lng();
        onChange(label);
        onDestinationResolved({ label, lat, lng });
        resetSession();
        setFocused(false);
        return;
      }

      const res = await apiRequest<{ formattedAddress: string; lat: number; lng: number }>(
        `/api/geocode?address=${encodeURIComponent(trimmed)}`,
        { auth: false }
      );
      onChange(res.formattedAddress);
      onDestinationResolved({ label: res.formattedAddress, lat: res.lat, lng: res.lng });
      resetSession();
      setFocused(false);
    } catch (err) {
      const rawMsg = err instanceof Error ? err.message : 'Address not found.';
      if (rawMsg.includes('ZERO_RESULTS')) {
        setGeoError('No matching destination found. Try a street address or city.');
      } else if (rawMsg.includes('OVER_QUERY_LIMIT')) {
        window.dispatchEvent(new CustomEvent('gmp-quota-exceeded'));
        setGeoError('Google Maps quota exceeded. Please try again later.');
      } else {
        setGeoError(rawMsg);
      }
    } finally {
      setGeocoding(false);
    }
  };

  return (
    <div className="relative">
      <form onSubmit={handleManualSubmit} className="relative flex items-center">
        <Search className="w-4 h-4 text-[#8B9BA3] absolute left-3 pointer-events-none" />
        <input
          type="text"
          value={value}
          onFocus={() => setFocused(true)}
          onBlur={() => window.setTimeout(() => setFocused(false), 180)}
          onChange={(e) => {
            setGeoError(null);
            onChange(e.target.value);
          }}
          placeholder="Search destination, street, or parking name..."
          className="w-full rounded-lg bg-[#111A1E] border border-[#32383B]/80 pl-9 pr-16 py-2.5 text-sm text-[#F2F6F8] placeholder:text-[#5C6D75] focus:outline-none focus:border-[#1CD4C6] transition-colors"
        />
        <div className="absolute right-2 flex items-center gap-1">
          {(isLoading || geocoding) && <Loader2 className="w-4 h-4 text-[#1CD4C6] animate-spin" />}
          {value && (
            <button
              type="button"
              onClick={() => {
                onChange('');
                resetSession();
                setGeoError(null);
                onClearDestination();
              }}
              className="p-1 text-[#8B9BA3] hover:text-white transition-colors"
              aria-label="Clear search"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>
      </form>

      {focused && suggestions.length > 0 && (
        <ul className="absolute left-0 right-0 mt-1.5 z-40 rounded-lg border border-[#32383B] bg-[#111A1E] shadow-2xl overflow-hidden divide-y divide-[#222A2E]/80 max-h-60 overflow-y-auto">
          {suggestions.map((suggestion) => {
            const pred = suggestion.placePrediction;
            if (!pred) return null;
            return (
              <li key={pred.placeId || pred.text.text}>
                <button
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => void handleSelectSuggestion(suggestion)}
                  className="w-full flex items-start gap-2.5 px-3 py-2.5 text-left text-xs text-[#DCE6E9] hover:bg-[#222A2E]/80 transition-colors"
                >
                  <MapPin className="w-3.5 h-3.5 text-[#1CD4C6] shrink-0 mt-0.5" />
                  <span className="truncate">{pred.text.text}</span>
                </button>
              </li>
            );
          })}
        </ul>
      )}

      {(error || geoError) && (
        <div className="mt-1.5 flex items-center justify-between text-xs text-amber-300">
          <span>{geoError || 'Place suggestions temporarily unavailable. Press Enter to geocode.'}</span>
          {error && (
            <button type="button" onClick={retry} className="underline text-[#1CD4C6] ml-2">
              Retry
            </button>
          )}
        </div>
      )}
    </div>
  );
}
