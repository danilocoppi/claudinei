export interface CodexCredits {
  balance: number | null
  unlimited: boolean
  blocked: boolean
  history?: { hours: number; decrease: number; perDay?: number; daysLeft?: number }
}
