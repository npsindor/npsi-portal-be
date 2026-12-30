import '../dist/config/load-env.js';
import 'reflect-metadata';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { ConfigService } from '@nestjs/config';
import sharp from 'sharp';
import { AppConfigService } from '../dist/config/app-config.service.js';
import { PrismaService } from '../dist/database/prisma.service.js';
import { ensureDigitalCard } from '../dist/sagun-cards/sagun-card.records.js';
import { sagunPrivateRoot } from '../dist/sagun/sagun.service.js';

// LOCAL DEMO ONLY (owner, 2026-12-30): 5 sample Shagun Bandhan profiles (3 grooms, 2 brides), approved and shown to
// members, each with a photo and a digital card, so Admin → Shagun Cards can print a card and a full booklet.
// Refuses any database that isn't a local one; never run it against the test or live server.
//
//   npm run build
//   node scripts/seed-dummy-sagun.mjs [--apply]
//   node scripts/seed-dummy-sagun.mjs --remove [--apply]
//
// Every row is easy to find and remove: ids start with "demo-sagun-" (users, one family "NPSI-FAM-DEMO-SAGUN" hidden
// from the home page, its members, profiles, files), profile references SGN-DEMO-0N, emails/passwords none and phones
// unverified (nobody can sign in as them). No notification, SMS, WhatsApp or e-mail is sent.

const args = process.argv.slice(2);
const apply = args.includes('--apply');
const remove = args.includes('--remove');
const LOCAL_DBS = ['npsi_local', 'npsi_local_restored', 'npsi_recover', 'npsi_dev'];
const PREFIX = 'demo-sagun-';
const FAMILY_ID = 'NPSI-FAM-DEMO-SAGUN';

const config = new AppConfigService(new ConfigService());
const prisma = new PrismaService(config);
const photoDir = sagunPrivateRoot(config.uploadsDir);

// [type, name, dob, height (cm), gotra, education, occupation, village, district, father, mother, father mobile, colour]
const PEOPLE = [
  ['GROOM', 'Rahul Patidar', '1997-04-12', 175, 'Kashyap', 'B.E. (Computer Science)', 'Software Engineer, Infosys Pune', 'Ghughari', 'Khargone', 'Ramesh Patidar', 'Sunita Patidar', '9000000301', '#7a1f2b'],
  ['BRIDE', 'Pooja Patidar', '1999-08-25', 160, 'Bhardwaj', 'M.Sc. (Chemistry)', 'Teacher, Kendriya Vidyalaya', 'Bagwa', 'Khargone', 'Suresh Patidar', 'Kavita Patidar', '9000000302', '#1f4e7a'],
  ['GROOM', 'Amit Mukati', '1996-01-30', 178, 'Vashishtha', 'MBA (Finance)', 'Branch Manager, SBI Indore', 'Kasrawad', 'Khargone', 'Mahesh Mukati', 'Rekha Mukati', '9000000303', '#2e6b3a'],
  ['BRIDE', 'Neha Choudhary', '2000-11-05', 158, 'Gautam', 'B.Pharm', 'Pharmacist, CHL Hospital', 'Indore', 'Indore', 'Dinesh Choudhary', 'Meena Choudhary', '9000000304', '#6b2e6b'],
  ['GROOM', 'Vikas Patidar', '1995-06-18', 172, 'Kashyap', 'B.Sc. (Agriculture)', 'Farmer & Agri-business owner', 'Sonipura', 'Khargone', 'Kamal Patidar', 'Anita Patidar', '9000000305', '#8a5a14'],
];

const pad = (n) => String(n).padStart(2, '0');
const initials = (name) => name.split(/\s+/).map((part) => part[0]).join('').slice(0, 2).toUpperCase();
const photoOf = (name, colour) =>
  sharp(
    Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg" width="450" height="600"><rect width="450" height="600" fill="${colour}"/>` +
        `<circle cx="225" cy="230" r="110" fill="#ffffff" fill-opacity="0.18"/><text x="225" y="270" font-family="Arial" font-size="120" font-weight="700" fill="#f5e6c8" text-anchor="middle">${initials(name)}</text>` +
        `<text x="225" y="470" font-family="Arial" font-size="34" fill="#f5e6c8" text-anchor="middle">SAMPLE</text></svg>`,
    ),
  )
    .jpeg({ quality: 85 })
    .toBuffer();

async function main() {
  const [{ db }] = await prisma.$queryRawUnsafe('SELECT DATABASE() AS db');
  if (!LOCAL_DBS.includes(db)) throw new Error(`Refusing to touch "${db}": demo data goes only into a local database (${LOCAL_DBS.join(', ')}).`);
  console.log(`Database: ${db} · ${apply ? 'APPLY' : 'dry run (add --apply to write)'}`);

  if (remove) {
    const profiles = await prisma.sagunProfile.findMany({ where: { id: { startsWith: PREFIX } }, select: { id: true } });
    console.log(`Would remove ${profiles.length} sample profiles, their cards and files, the sample family and users.`);
    if (!apply) return;
    await prisma.sagunProfile.deleteMany({ where: { id: { startsWith: PREFIX } } }); // cards, files cascade
    await prisma.familyMember.deleteMany({ where: { familyId: FAMILY_ID } });
    await prisma.family.deleteMany({ where: { familyId: FAMILY_ID } });
    await prisma.user.deleteMany({ where: { id: { startsWith: PREFIX } } });
    for (let i = 1; i <= PEOPLE.length; i += 1) await rm(path.join(photoDir, `${PREFIX}photo-${pad(i)}.jpg`), { force: true });
    console.log('Removed.');
    return;
  }

  if (await prisma.sagunProfile.findFirst({ where: { id: { startsWith: PREFIX } } })) {
    console.log('Sample profiles already exist (run with --remove --apply first to recreate them).');
    return;
  }
  console.log(`Would add ${PEOPLE.length} sample profiles: ${PEOPLE.map((p) => p[1]).join(', ')}`);
  if (!apply) return;

  await mkdir(photoDir, { recursive: true });
  const now = new Date();
  await prisma.family.create({
    data: { id: `${PREFIX}family`, familyId: FAMILY_ID, familyName: 'Patidar (Sample)', headName: 'Ramesh Patidar', status: 'ACTIVE', city: 'Khargone', district: 'Khargone', state: 'Madhya Pradesh', village: 'Ghughari', nativePlace: 'Ghughari', registrationDate: now, memberCount: PEOPLE.length, showOnHome: false },
  });
  for (const [index, person] of PEOPLE.entries()) {
    const n = pad(index + 1);
    const [type, name, dob, height, gotra, education, occupation, village, district, father, mother, fatherMobile, colour] = person;
    const userId = `${PREFIX}u${n}`;
    const memberId = `${PREFIX}m${n}`;
    const profileId = `${PREFIX}p${n}`;
    const photoId = `${PREFIX}f${n}`;
    const filename = `${PREFIX}photo-${n}.jpg`;
    const photo = await photoOf(name, colour);
    await writeFile(path.join(photoDir, filename), photo);
    await prisma.user.create({ data: { id: userId, fullName: name, role: 'user', status: 'active', phone: fatherMobile, phoneVerified: false, isVerified: false } });
    await prisma.familyMember.create({
      data: { id: memberId, familyId: FAMILY_ID, name, relationship: index === 0 ? 'Son' : type === 'BRIDE' ? 'Daughter' : 'Son', gender: type === 'BRIDE' ? 'Female' : 'Male', dob: new Date(`${dob}T00:00:00Z`), status: 'ACTIVE' },
    });
    const data = {
      candidateType: type,
      fullName: name,
      photoFileId: photoId,
      dob,
      birthTime: '06:30',
      birthPlace: village,
      maritalStatus: 'NEVER_MARRIED',
      height,
      bloodGroup: ['B+', 'O+', 'A+', 'AB+', 'O-'][index],
      gotra,
      community: index % 2 ? 'KADVA' : 'LEVA',
      education,
      occupation,
      monthlyIncome: [85000, 45000, 120000, 40000, 60000][index],
      fatherMobile,
      residentialAddress: `${10 + index}, Main Road, ${village}`,
      district,
      state: 'Madhya Pradesh',
      country: 'India',
      pincode: district === 'Indore' ? '452001' : '451001',
      fatherName: father,
      motherName: mother,
      mamaGotra: ['Bhardwaj', 'Kashyap', 'Gautam', 'Vashishtha', 'Bhardwaj'][index],
      brothers: 1,
      sisters: 1,
      familyType: index % 2 ? 'NUCLEAR' : 'JOINT',
      familyBackground: 'Respected farming family of the Nimad Patidar Samaj.',
      nativeVillage: village,
      familyAddress: `${10 + index}, Main Road, ${village}, ${district}`,
      preferredAgeMin: type === 'GROOM' ? 22 : 25,
      preferredAgeMax: type === 'GROOM' ? 28 : 32,
      preferredEducation: 'Graduate',
      preferredLocation: 'Indore / Khargone',
      candidateConsent: true,
      displayConsent: true,
      shareContact: true,
      bookletContactConsent: true,
      visibility: 'MEMBERS',
      matrimonialConsent: true,
      accuracyConsent: true,
      termsConsent: true,
    };
    await prisma.sagunProfile.create({
      data: {
        id: profileId,
        userId,
        reference: `SGN-DEMO-${n}`,
        data,
        displayName: name,
        candidateType: type,
        birthDate: new Date(`${dob}T00:00:00Z`),
        city: village,
        gotra,
        education,
        occupation,
        maritalStatus: 'NEVER_MARRIED',
        status: 'APPROVED',
        visibility: 'MEMBERS',
        familyId: FAMILY_ID,
        memberId,
        village,
        submittedAt: now,
        approvedAt: now,
      },
    });
    await prisma.sagunFile.create({ data: { id: photoId, profileId, kind: 'PHOTO', filename, mime: 'image/jpeg', size: photo.length } });
    const card = await ensureDigitalCard(prisma, profileId, now);
    await prisma.sagunDigitalCard.update({ where: { id: card.id }, data: { selectedForBooklet: true } });
    console.log(`  ${card.profileCode}  ${name} (${type === 'BRIDE' ? 'bride' : 'groom'}, ${village})`);
  }
  console.log('Done. Admin → Shagun Cards shows them; open a card or generate the booklet for the digital copy.');
}

main()
  .catch((error) => {
    console.error(error.message || error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
