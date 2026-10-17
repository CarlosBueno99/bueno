declare module 'steam-user' {
  const SteamUser: any
  export default SteamUser
}
declare module 'globaloffensive' {
  const GlobalOffensive: any
  export default GlobalOffensive
}

declare module 'globaloffensive-sharecode' {
  export class ShareCode {
    constructor(value: string)
    decode(): { matchId: string; outcomeId: string; token: string } | false
  }
}
