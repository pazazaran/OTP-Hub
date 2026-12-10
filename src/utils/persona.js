import crypto from 'node:crypto';
import { generateHumanPrefix, generatePassword, sanitizePrefix } from './random.js';

const COUNTRY_PROFILES = Object.freeze({
  US: {
    country: 'US',
    firstNames: ['Alex', 'Maya', 'Jordan', 'Claire', 'Ethan', 'Nora', 'Liam', 'Chloe', 'Lucas', 'Sofia'],
    lastNames: ['Carter', 'Brooks', 'Hayes', 'Bennett', 'Foster', 'Reed', 'Parker', 'Cole', 'Morgan', 'Price'],
    cities: [
      { city: 'Austin', region: 'TX', postal: () => String(crypto.randomInt(78701, 78759)) },
      { city: 'Seattle', region: 'WA', postal: () => String(crypto.randomInt(98101, 98199)) },
      { city: 'Denver', region: 'CO', postal: () => String(crypto.randomInt(80201, 80249)) },
      { city: 'Boston', region: 'MA', postal: () => `0${crypto.randomInt(2108, 2199)}` },
    ],
  },
  UK: {
    country: 'UK',
    firstNames: ['Oliver', 'Amelia', 'Harry', 'Isla', 'George', 'Freya', 'Arthur', 'Poppy'],
    lastNames: ['smith', 'Clarke', 'Taylor', 'Davies', 'Evans', 'Wright', 'Walker', 'Green'].map(
      (s) => s.charAt(0).toUpperCase() + s.slice(1)
    ),
    cities: [
      { city: 'London', region: 'Greater London', postal: () => `EC1A ${crypto.randomInt(1, 9)}BB` },
      { city: 'Manchester', region: 'Greater Manchester', postal: () => `M${crypto.randomInt(1, 9)} ${crypto.randomInt(1, 9)}AE` },
      { city: 'Bristol', region: 'South West', postal: () => `BS${crypto.randomInt(1, 8)} ${crypto.randomInt(1, 9)}DJ` },
    ],
  },
  CA: {
    country: 'CA',
    firstNames: ['Liam', 'Charlotte', 'Noah', 'Olivia', 'Logan', 'Emma', 'Ethan', 'Aria'],
    lastNames: ['Tremblay', 'Campbell', 'Martin', 'Wilson', 'Stewart', 'Clark', 'MacLeod', 'Roy'],
    cities: [
      { city: 'Toronto', region: 'ON', postal: () => `M5V ${crypto.randomInt(1, 9)}T${crypto.randomInt(1, 9)}` },
      { city: 'Vancouver', region: 'BC', postal: () => `V6B ${crypto.randomInt(1, 9)}K${crypto.randomInt(1, 9)}` },
      { city: 'Montreal', region: 'QC', postal: () => `H2X ${crypto.randomInt(1, 9)}Y${crypto.randomInt(1, 9)}` },
    ],
  },
  DE: {
    country: 'DE',
    firstNames: ['Jonas', 'Hannah', 'Leon', 'Mia', 'Lukas', 'Sofia', 'Felix', 'Lina'],
    lastNames: ['Weber', 'Meyer', 'Wagner', 'Becker', 'Hoffmann', 'Schulz', 'Keller', 'Richter'],
    cities: [
      { city: 'Berlin', region: 'BE', postal: () => String(crypto.randomInt(10115, 10999)) },
      { city: 'Munich', region: 'BY', postal: () => String(crypto.randomInt(80331, 81929)) },
      { city: 'Hamburg', region: 'HH', postal: () => String(crypto.randomInt(20095, 22769)) },
    ],
  },
  FR: {
    country: 'FR',
    firstNames: ['Gabriel', 'Emma', 'Raphael', 'Jade', 'Louis', 'Louise', 'Jules', 'Alice'],
    lastNames: ['Bernard', 'Dubois', 'Moreau', 'Laurent', 'Simon', 'Lefevre', 'Mercier', 'Dupont'],
    cities: [
      { city: 'Paris', region: 'IDF', postal: () => String(crypto.randomInt(75001, 75020)) },
      { city: 'Lyon', region: 'ARA', postal: () => String(crypto.randomInt(69001, 69009)) },
    ],
  },
  NL: {
    country: 'NL',
    firstNames: ['Daan', 'Julia', 'Sem', 'Emma', 'Milan', 'Tess', 'Levi', 'Sophie'],
    lastNames: ['Bakker', 'Visser', 'Smit', 'Meijer', 'De Vries', 'Jansen', 'Mulder', 'Bos'],
    cities: [
      { city: 'Amsterdam', region: 'NH', postal: () => `${crypto.randomInt(1011, 1099)} AB` },
      { city: 'Rotterdam', region: 'ZH', postal: () => `${crypto.randomInt(3011, 3099)} CD` },
    ],
  },
  AU: {
    country: 'AU',
    firstNames: ['Jack', 'Charlotte', 'William', 'Amelia', 'Noah', 'Isla', 'Leo', 'Mia'],
    lastNames: ['Smith', 'Jones', 'Williams', 'Brown', 'Wilson', 'Taylor', 'White', 'Martin'],
    cities: [
      { city: 'Sydney', region: 'NSW', postal: () => String(crypto.randomInt(2000, 2099)) },
      { city: 'Melbourne', region: 'VIC', postal: () => String(crypto.randomInt(3000, 3099)) },
    ],
  },
});

const COMPANIES = [
  'Northstar Labs',
  'Bluepeak Systems',
  'Harborline Studio',
  'Clearview Cloud',
  'Brightway Ops',
  'Oakridge Ventures',
  'Veridian Metrics',
  'Summitline Tech',
];

/**
 * Generates a realistic, synthetic QA test persona localized to the target country.
 */
export function generateQaPersona({ country = 'US', handle = '' } = {}) {
  const code = String(country || 'US').trim().toUpperCase();
  const profile = COUNTRY_PROFILES[code] || COUNTRY_PROFILES.US;

  const firstName = profile.firstNames[crypto.randomInt(profile.firstNames.length)];
  const lastName = profile.lastNames[crypto.randomInt(profile.lastNames.length)];
  const fullName = `${firstName} ${lastName}`;
  const loc = profile.cities[crypto.randomInt(profile.cities.length)];
  const cleanedHandle = sanitizePrefix(handle);
  const username =
    cleanedHandle ||
    generateHumanPrefix({ allowDot: false }) ||
    `${firstName.toLowerCase()}${lastName.toLowerCase().replace(/\s+/g, '')}${crypto.randomInt(10, 999)}`;

  const birthYear = crypto.randomInt(1985, 2001);
  const birthMonth = String(crypto.randomInt(1, 13)).padStart(2, '0');
  const birthDay = String(crypto.randomInt(1, 29)).padStart(2, '0');

  return {
    fullName,
    firstName,
    lastName,
    username,
    password: generatePassword(),
    company: COMPANIES[crypto.randomInt(COMPANIES.length)],
    city: loc.city,
    region: loc.region,
    postalCode: loc.postal(),
    country: code || profile.country,
    birthDate: `${birthYear}-${birthMonth}-${birthDay}`,
  };
}

const ALLOWED_PERSONA_KEYS = Object.freeze([
  'fullName',
  'firstName',
  'lastName',
  'username',
  'password',
  'company',
  'city',
  'region',
  'postalCode',
  'country',
  'birthDate',
]);

/**
 * Allowlists and bounds caller-supplied persona attributes.
 */
export function sanitizePersona(rawPersona) {
  if (!rawPersona || typeof rawPersona !== 'object' || Array.isArray(rawPersona)) {
    return null;
  }
  const clean = {};
  for (const key of ALLOWED_PERSONA_KEYS) {
    const val = rawPersona[key];
    if (typeof val === 'string') {
      const trimmed = val.trim().slice(0, 128);
      if (trimmed) clean[key] = trimmed;
    }
  }
  return Object.keys(clean).length > 0 ? clean : null;
}
