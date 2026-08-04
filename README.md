# Nuclear Option Mission Editor

A web-based custom mission editor and 3D scenery viewer for the game Nuclear Option. It lets you visualize and tweak your mission files through a tactical UI instead of digging through raw data by hand or using the in-game mission editor that's lacking in features currently (you know how it is).

![](preview.png)

## Features (or at least what we're trying to build)

- **3D Scenery Viewer:** Pan and orbit around a 3D representation of the mission environment. 
- **Object Manipulation:** Click on units or buildings to edit their properties, positions, and orientations.
- **Batch Editing:** Select multiple objects at once to move them as a group, duplicate, or delete them.
- **Scenery Objects Generation:** Experimental tools to help move, rotate, group, and extend structural objects to build massive custom structures. Currently we only support Flat platform, 50D Pillar, and Large Platform.
- **Objective and Outcome editor:** Easily edit objectives and outcomes, including but not limited to selecting certain units or groups with search and filter features. Very helpful if you want to select all Dynamo ships with certain names to be assigned to a `Spawn Unit` Outcome, for example.

**Note**: It is recommended to use the tool while opening the mission in the game to see the generated objects, because in our 3D tool we haven't show the terrain or units yet. And "Create new Object" is not ready yet, you have to initialize the structures from in-game editor first.

## State of the Project

I'll be upfront about this: most of the features you see here are either a work in progress, temporary placeholders, or probably bugged in some way. This is very much a rough tool right now, not a finished product. 

We rely heavily on people trying it out, breaking things, and giving us feedback. If something doesn't work right, looks weird, or you just have an idea, please open a thread in the GitHub issues section. Your testing is what keeps this moving forward!

## Getting started (Running it locally)

Want to run this on your own PC? Here is waht you need to do:

1. **Download the code:** Clone the repository or download the ZIP file.
   ```bash
   git clone https://github.com/Faryzal2020/NOME.git
   ```
2. **Install Node.js:** Make sure you have Node.js installed on your machine.
3. **Install dependencies:** Open a terminal in the project folder and run:
   ```bash
   npm install
   ```
4. **Fire it up:** Start the developemnt server by running:
   ```bash
   npm run start
   ```
   *(Alternatively, you can just double-click the `start_server.bat` file if you are on Windows).*
5. **Open your browser:** The console will spit out a local web address (like `http://localhost:3000` or similar). Just open that link to start editing.

## Donation
If you think this tool is cool and helpful, and if you care enough you can support my work by donating a bit to my [ko-fi](https://ko-fi.com/faryzal2020).
