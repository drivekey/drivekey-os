// Current public LI.FI dependencies copied from the existing reviewed deployment pins.
// Source SHA-256: d5b5d83a6aa03db680ba0735eeb713c71fb9d77fe9f09ac87a1a8bac301d7ebf.
// Fixed code/storage only: quotes and removable media cannot choose these identities.
export const LIFI_CURRENT_PINS = {
  "Diamond": {
    "address": "0x1231DEB6f5749EF6cE6943a275A1D3E7486F4EaE",
    "codeHash": "0x828f8a0694bfba25c80a406283f149d701cdc944acbbc18b57315cf157db9220",
    "storage": [
      {
        "key": "0xc8fcad8db84d3cc18b4c41d551ea0ee66dd599cde068d998e57d5e09332c1320",
        "value": "485654374020416490482939377374374554956096404206"
      },
      {
        "key": "0x5562126e3efcd8728c63dd6cb1edd6e1ba6e1fa4df857af7274ad8371b239695",
        "value": "4400818787800649105362110625133860996669017517612"
      },
      {
        "key": "0x9f0ce991cd9c4f6eaf19f214129f7a5c88ce0f46a01a0f164d4f0d44366a92a8",
        "value": "1413537835232844912186069555569406610668077288127"
      },
      {
        "key": "0xcae9981319c4ebb080d782e23b1634cf1712a6ca2c786bfb47524a7bb3ecf3be",
        "value": "0"
      },
      {
        "key": "0x1b388b9e78f3c7362af3586cddfcfe935850fcc76e433db055e4026e9b25ba60",
        "value": "1"
      },
      {
        "key": "0x0bec691802661a606c8bc6fe9577f8e94849b97a5ffd094963f0c77c0585626c",
        "value": "2939317150469746187158425792417577977013084974636"
      },
      {
        "key": "0x60355cd4ae78e8cd13e33a796ec1ca6c8ebfe9b51fffc1866272006fb9251c7d",
        "value": "1"
      },
      {
        "key": "0xa32d21b6701bac70ca15401cfcfd312eaa8207eeb1b145f6b812b87327ac4095",
        "value": "1"
      }
    ]
  },
  "Facet": {
    "address": "0x02Db8a1c2170AEE6cd17715EcD1c567C9B296E2c",
    "codeHash": "0xe014807aa0af9c5f735ccb002e1a54ae9152986b5f17143ba7c0c52899545040",
    "storage": []
  },
  "FeeForwarder": {
    "address": "0xDe2b920506EE931a6A2ABDF566526220214FBbAE",
    "codeHash": "0x99a76627aece8903612e0246c10f13a46e511a0a074d9a4e68987a28c78ebd52",
    "storage": [
      {
        "key": "0x0000000000000000000000000000000000000000000000000000000000000000",
        "value": "47912871113664278029639091598078610644557067195"
      },
      {
        "key": "0x0000000000000000000000000000000000000000000000000000000000000001",
        "value": "0"
      }
    ]
  },
  "Sushi": {
    "address": "0xAC4c6e212A361c968F1725b4d055b47E63F80b75",
    "codeHash": "0x0f03d21210d372bcd652717df8057c8bf40d1b4fcc4db49614de1e56be80db51",
    "storage": []
  },
  "Executor": {
    "address": "0xB36599414542F6630d411485d968f25592cA9091",
    "codeHash": "0xfd8f99600f5116c93bb79d5f766d30168f25aa396798519f596a23119558e977",
    "storage": []
  },
  "SafeExecutor": {
    "address": "0xAD27827C312Cd5E71311d68e180a9872d42dE23D",
    "codeHash": "0x67dbb96e562812cb3d1fea1468574a66029a602ff944088f1c66c33c104bb595",
    "storage": []
  },
  "USDC": {
    "address": "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48",
    "codeHash": "0xd80d4b7c890cb9d6a4893e6b52bc34b56b25335cb13716e0d1d31383e6b41505",
    "storage": [
      {
        "key": "0x7050c9e0f4ca769c69bd3a8ef740bc37934f8e2c036e5a723fd8ee048ed3f8c3",
        "value": "384295526066211940175725022778205173214649516765"
      },
      {
        "key": "0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc",
        "value": "0"
      }
    ]
  },
  "USDCImplementation": {
    "address": "0x43506849D7C04F9138D1A2050bbF3A0c054402dd",
    "codeHash": "0xcdfb7d322961af3acae7a8f7ee8b69c205b36f576cc5b077f170c7eb8ecbe3ea",
    "storage": []
  }
} as const;
export const LIFI_CURRENT_FEE_RECIPIENT = '0xc06ebbefd94032b85424d51906e2a335efae264b';
export const LIFI_CURRENT_EXECUTOR_SELECTOR = '0x01a8a270';
