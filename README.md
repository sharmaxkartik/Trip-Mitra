# TripMitra — AI travel planner

A lightweight travel-planning chat app built with vanilla HTML/CSS/JavaScript and a dependency-free Node.js proxy.

## Included
- Conversational trip setup: origin, destination, dates, travellers and budget.
- Day-by-day itinerary and transport comparison.
- Hotel comparison with Google Hotels results when the configured SerpAPI credential is active; AI estimates remain clearly labelled.
- Budget breakdown, interactive itinerary map, AI-ranked nearby cafés/restaurants from OpenStreetMap, weather and printable PDF export.
- Responsive AI-chat-inspired interface.

## Run locally
1. Install Node.js 18 or newer.
2. Open `server.js` and check the API credentials in the constants at the top. No `.env` file or environment-variable setup is used.
3. Run `node server.js`.
4. Open http://localhost:3000.

## APIs
| API | Purpose |
|---|---|
| Groq | AI chat and trip-plan generation |
| SerpAPI Google Hotels | Live hotel listings/prices |
| Open-Meteo | Weather (no key) |
| Nominatim / OpenStreetMap | Map geocoding, tiles and nearby restaurant/café discovery (Overpass API) |
| Wikipedia REST | Destination hero image |

## Important security note
Credentials are stored directly in `server.js` as requested and are only used by the local server, never sent to the browser. Do not publish or share this source ZIP publicly. If credentials have been exposed, rotate them with their providers.

## Price transparency
Transport fares and itinerary costs are AI-generated estimates, not booking quotes. Hotel prices are labelled live only when returned by SerpAPI. Verify availability, fares, opening hours and booking terms before paying.


## Nearby food discovery
Open the Itinerary tab and select **Find nearby places** under the interactive map. TripMitra fetches mapped cafés and restaurants around the destination from OpenStreetMap, then uses the configured Groq model to rank a short list. Map pins and Google Maps links help you navigate. Coverage depends on OpenStreetMap contributions; opening hours and details may be incomplete, so verify before visiting.
