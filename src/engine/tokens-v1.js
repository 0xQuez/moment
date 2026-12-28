// GENERATED FILE — do not edit by hand.
// Written by scripts/sync-engine-tokens.mjs from docs/design-tokens.json (sections:
// canvas, keyframes, temperature, rareTraits). gen-v1.js consumes these numbers directly so that a later change to
// the live UI tokens cannot alter art that was already posted. `npm run test:unit` fails if
// this copy drifts from the JSON.

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const key of Object.keys(value)) deepFreeze(value[key]);
    Object.freeze(value);
  }
  return value;
}

export const ENGINE_TOKENS = deepFreeze({
  "schemaVersion": 1,
  "generatorVersion": "v1.0.0",
  "canvas": {
    "width": 800,
    "height": 1000,
    "skyMidStop": 0.58,
    "ambientTintOpacity": 0.14,
    "paperBuildColor": "#100F1D",
    "motifHighlight": "#F6E4C0",
    "matteColor": "#11101A",
    "thumbnailWidth": 384,
    "thumbnailHeight": 480,
    "snapshotMaxHeight": 1600
  },
  "keyframes": [
    {
      "hour": 5,
      "skyTop": "#111A36",
      "skyMid": "#534A68",
      "skyBottom": "#B57876",
      "ambientTint": "#C28499",
      "inkColor": "#EFCEBE",
      "brightness": 0.32
    },
    {
      "hour": 6,
      "skyTop": "#304869",
      "skyMid": "#9D727E",
      "skyBottom": "#EAB18B",
      "ambientTint": "#E6A093",
      "inkColor": "#F8E1C5",
      "brightness": 0.52
    },
    {
      "hour": 7.5,
      "skyTop": "#5985A5",
      "skyMid": "#99B2BF",
      "skyBottom": "#F1D0A7",
      "ambientTint": "#F0BB94",
      "inkColor": "#3C5268",
      "brightness": 0.75
    },
    {
      "hour": 10,
      "skyTop": "#5A91B5",
      "skyMid": "#9FC1D0",
      "skyBottom": "#E2DBBF",
      "ambientTint": "#B1D0D9",
      "inkColor": "#304C63",
      "brightness": 0.94
    },
    {
      "hour": 13,
      "skyTop": "#427EA9",
      "skyMid": "#9ABED3",
      "skyBottom": "#DFE4D5",
      "ambientTint": "#C3DCE4",
      "inkColor": "#294358",
      "brightness": 1
    },
    {
      "hour": 16,
      "skyTop": "#557C9A",
      "skyMid": "#A4B5B8",
      "skyBottom": "#E5C697",
      "ambientTint": "#E6B787",
      "inkColor": "#3F475D",
      "brightness": 0.86
    },
    {
      "hour": 18,
      "skyTop": "#394768",
      "skyMid": "#9B646E",
      "skyBottom": "#EAA475",
      "ambientTint": "#ED9E79",
      "inkColor": "#F8DEAD",
      "brightness": 0.66
    },
    {
      "hour": 19,
      "skyTop": "#232D50",
      "skyMid": "#674568",
      "skyBottom": "#C0797C",
      "ambientTint": "#CA8298",
      "inkColor": "#F0C4AE",
      "brightness": 0.43
    },
    {
      "hour": 20,
      "skyTop": "#151E3C",
      "skyMid": "#37365C",
      "skyBottom": "#785877",
      "ambientTint": "#9A84BE",
      "inkColor": "#DACBE9",
      "brightness": 0.25
    },
    {
      "hour": 21,
      "skyTop": "#0E142B",
      "skyMid": "#222944",
      "skyBottom": "#4E4261",
      "ambientTint": "#747BAE",
      "inkColor": "#CBCDEA",
      "brightness": 0.18
    }
  ],
  "temperature": {
    "minC": -10,
    "neutralC": 18,
    "maxC": 38,
    "fallbackC": 18,
    "coolTint": "#7DA2DE",
    "warmTint": "#ECAA75",
    "maxMix": 0.24,
    "targetStrength": {
      "skyTop": 0.65,
      "skyMid": 1,
      "skyBottom": 1,
      "ambientTint": 1,
      "inkColor": 0
    }
  },
  "rareTraits": {
    "full_moon": {
      "accent": "#F6E4C0",
      "badge": {
        "foreground": "#543819",
        "background": "#F1E5CF"
      }
    },
    "local_midnight": {
      "accent": "#6E48AC",
      "badge": {
        "foreground": "#3D295E",
        "background": "#EAE2F2"
      }
    },
    "first_of_utc_day": {
      "accent": "#F3CD78",
      "stampBackground": "#38291C",
      "badge": {
        "foreground": "#483015",
        "background": "#F4DEAA"
      }
    },
    "thunderstorm": {
      "accent": "#DCE7F4",
      "badge": {
        "foreground": "#2E435C",
        "background": "#E0E9EF"
      }
    }
  }
});
