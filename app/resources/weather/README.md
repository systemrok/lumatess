# Weather city index

The Weather city picker uses [`cities.gz`](cities.gz), a compact index derived from [OpenWeather’s city list](https://bulk.openweathermap.org/sample/city.list.json.gz). The index contains city data, not forecasts.

State, province and region names are adapted from [GeoNames](https://www.geonames.org/), licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Lumatess joins the [worldwide gazetteer and first-level administrative names](https://download.geonames.org/export/dump/) by numeric place ID and matching country code, never by nearest coordinates or city name. Missing matches retain the original state if available. No geocoding service is contacted during search.

To refresh, run `python tools/enrich-weather-regions.py app/resources/weather/cities.gz allCountries.zip admin1CodesASCII.txt new-cities.gz`. The first six fields and catalog order are preserved; the optional seventh field is the GeoNames region and an eighth field of `true` marks identical city/region/country labels across the entire catalog. Those entries retain their IDs in the picker even if they appear on different pages.

GeoNames input SHA-256 for this snapshot:

- `allCountries.zip`: `cda9a570da0b29a88ba93027d042604a519a49bb696e7e8785a82768e79f7fc8`
- `admin1CodesASCII.txt`: `2e4867f5397acb056ea26377601b57af37cb4c81399770225018e9e439e91ad3`