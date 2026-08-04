// verify-outcome.js - Verify units in an outcome

const fs = require('fs');

const missionPath = './Confrontation Co-op as PALA Expanded.json';
const outcomeUniqueName = 'Spawn_TheTowerUnits';

console.log('Loading mission file...');
const mission = JSON.parse(fs.readFileSync(missionPath, 'utf8'));

const outcome = mission.objectives.Outcomes.find(o => o.UniqueName === outcomeUniqueName);

if (!outcome) {
    console.log(`❌ Outcome "${outcomeUniqueName}" not found!`);
    process.exit(1);
}

console.log('\n═══════════════════════════════════════════════════════════');
console.log(`  Outcome: ${outcome.UniqueName}`);
console.log('═══════════════════════════════════════════════════════════');
console.log(`Type: ${outcome.TypeName}`);
console.log(`Total Data entries: ${outcome.Data.length}\n`);

console.log('All entries:');
outcome.Data.forEach((d, i) => {
    console.log(`  ${(i + 1).toString().padStart(2)}. ${d.StringValue}`);
});

console.log('\n═══════════════════════════════════════════════════════════');
console.log(`✅ Total: ${outcome.Data.length} units in outcome`);
console.log('═══════════════════════════════════════════════════════════');
