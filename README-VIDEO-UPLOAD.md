# Property Video Upload & Analysis System

## Overview

This system provides a complete web interface for uploading property videos, processing them through AI analysis, and viewing comprehensive room-by-room results.

## Components

### 1. **Upload Interface** (`upload.html`)

- Beautiful drag-and-drop video upload interface
- Real-time upload progress tracking
- Processing status monitoring with step-by-step updates
- Supports MP4, MOV, AVI formats (max 500MB)

### 2. **Server** (`server.js`)

- Express server handling video uploads
- Automatic frame extraction using FFmpeg
- Triggers the AI analysis pipeline
- Serves both upload and viewer interfaces

### 3. **Processing Pipeline** (`index2.js`)

- Extracts frames from video
- Classifies rooms using OpenAI GPT-4
- Groups frames by room ID
- Estimates room areas
- Selects best images for each room

### 4. **Results Viewer** (`room-viewer.html`)

- Tabbed interface for all rooms
- Shows area estimates with confidence levels
- Displays selected best images with quality scores
- Shows all images organized by room

## Installation

1. **Install Dependencies**:

```bash
npm install
```

2. **Install FFmpeg** (if not already installed):

- Mac: `brew install ffmpeg`
- Ubuntu: `sudo apt-get install ffmpeg`
- Windows: Download from [ffmpeg.org](https://ffmpeg.org/download.html)

3. **Set OpenAI API Key**:
   Make sure your OpenAI API key is set in `index2.js` line 1-2

## Usage

### Start the Server

```bash
npm start
```

This will start the server at `http://localhost:3000`

### Upload and Process Video

1. **Open Upload Interface**: Navigate to `http://localhost:3000`

2. **Upload Video**:

   - Drag and drop your property video OR
   - Click to browse and select file
   - Click "Upload and Analyze"

3. **Monitor Progress**:

   - Watch real-time progress through 5 stages:
     - ✓ Uploading Video
     - ✓ Extracting Frames
     - ✓ AI Classification
     - ✓ Area Analysis
     - ✓ Complete

4. **View Results**:
   - Click "View Analysis Results" button when complete
   - OR navigate to `http://localhost:3000/viewer`

### Processing Flow

```
Video Upload → Frame Extraction → AI Classification → Room Grouping →
Area Estimation → Best Image Selection → Results Display
```

## API Endpoints

- `POST /upload-video` - Upload video file
- `GET /processing-status` - Check processing status
- `GET /timeline-data` - Get analysis results
- `GET /` - Serve upload interface
- `GET /viewer` - Serve results viewer

## Processing Details

### What Happens During Processing:

1. **Frame Extraction**:

   - Extracts 1 frame per second at 640px width
   - Saves as `scene-XXX.jpg` in `frames/` directory

2. **AI Classification**:

   - Each frame is analyzed by GPT-4 to identify:
     - Room type (bedroom, kitchen, bathroom, etc.)
     - Amenities present (bed, sofa, AC, etc.)
     - Confidence level

3. **Room Grouping**:

   - Consecutive frames of same room type are grouped
   - Handles transitions and merges attached spaces

4. **Area Estimation**:

   - Uses all frames of each room
   - Estimates area based on furniture dimensions
   - Provides confidence level and reasoning

5. **Best Image Selection**:
   - Analyzes each image for:
     - Quality (clarity, lighting)
     - Content (visible features)
     - Composition (viewing angle)
   - Selects top 3 images per room

## Property Type Detection (BHK/RK)

The system automatically detects the property configuration:

### BHK (Bedroom, Hall, Kitchen)

- **1 BHK**: 1 Bedroom + 1 Living Room + Kitchen
- **2 BHK**: 2 Bedrooms + 1 Living Room + Kitchen
- **3 BHK**: 3 Bedrooms + 1 Living Room + Kitchen
- **4+ BHK**: 4 or more Bedrooms + Living Room + Kitchen

### Other Types

- **1 RK**: 1 Room + Kitchen (no separate living room)
- **Studio**: No bedrooms, just living area + kitchen

### Additional Notation

- **+T**: Indicates number of bathrooms/toilets (e.g., "2 BHK + 2T")

The property type is:

- Displayed prominently in the statistics dashboard
- Shown in the success message after processing
- Included in the final analysis results

## Output Files

- `input.mp4` - Uploaded video (overwritten each time)
- `frames/` - Extracted video frames
- `scenes.log` - FFmpeg extraction log
- `timeline.json` - Complete analysis results (includes BHK info)
- `processing-status.json` - Current processing status
- `processing.log` - Detailed processing log

## Features

### Upload Interface

- ✅ Drag & drop support
- ✅ File validation
- ✅ Progress tracking
- ✅ Real-time status updates
- ✅ Processing step visualization
- ✅ Error handling

### Analysis Results

- ✅ **Automatic BHK/RK detection** (1BHK, 2BHK, 3BHK, 1RK, Studio, etc.)
- ✅ Room-by-room tabs
- ✅ Area estimates with confidence
- ✅ Best image selection with scores
- ✅ Complete image gallery
- ✅ Enhanced statistics dashboard with property type

## Troubleshooting

### Video won't upload

- Check file size is under 500MB
- Ensure video format is supported (MP4, MOV, AVI)
- Check server is running (`npm start`)

### Processing fails

- Verify OpenAI API key is valid
- Check FFmpeg is installed
- Ensure enough disk space for frames
- Check console for error messages

### Results not showing

- Wait for processing to complete
- Check `timeline.json` was created
- Refresh the viewer page

## System Requirements

- Node.js 16+
- FFmpeg
- 2GB+ RAM
- Valid OpenAI API key with GPT-4 access
- Modern web browser

## Performance Notes

- Processing time: ~5-10 minutes for typical property video
- API costs: ~$1-3 per video depending on length
- Disk space: ~100-200MB for extracted frames

## Security Notes

- Videos are saved as `input.mp4` (overwritten)
- No authentication implemented (add for production)
- Files are stored locally on server
- API key should be in environment variables for production

## Future Enhancements

- [ ] Multiple video queue support
- [ ] User authentication
- [ ] Cloud storage integration
- [ ] Export reports as PDF
- [ ] Real-time processing progress percentage
- [ ] Video preview before upload
- [ ] Batch processing support
