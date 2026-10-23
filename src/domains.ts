// CCNA 200-301 v1.1 blueprint domains and their exam weights (%).
export type Domain = '1' | '2' | '3' | '4' | '5' | '6';
export const DOMAIN_NAMES: Record<Domain, string> = {
  '1': 'Network Fundamentals',
  '2': 'Network Access',
  '3': 'IP Connectivity',
  '4': 'IP Services',
  '5': 'Security Fundamentals',
  '6': 'Automation & Programmability',
};
export const DOMAIN_WEIGHT: Record<Domain, number> = { '1': 20, '2': 20, '3': 25, '4': 10, '5': 15, '6': 10 };
