package api

import (
	"bytes"
	"compress/gzip"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
)

// SourceMapUpload names one map: where its bundle is served and the build it
// came from.
type SourceMapUpload struct {
	Service string
	Version string
	// BundlePath is the URL path of the minified file, e.g. /assets/index-a1b2.js.
	BundlePath string
	// MapDir is the map file's directory relative to the repository root.
	MapDir     string
	Repository string
	Revision   string
}

// SourceMapStored is the server's answer to an upload.
type SourceMapStored struct {
	MapID    string `json:"mapId"`
	Segments int    `json:"segments"`
}

// UploadSourceMap sends one map, gzipped, to POST /api/source-maps.
func (c *Client) UploadSourceMap(ctx context.Context, upload SourceMapUpload, mapJSON []byte) (*SourceMapStored, error) {
	var body bytes.Buffer
	zw := gzip.NewWriter(&body)
	if _, err := zw.Write(mapJSON); err != nil {
		return nil, err
	}
	if err := zw.Close(); err != nil {
		return nil, err
	}
	query := url.Values{
		"service":    {upload.Service},
		"bundlePath": {upload.BundlePath},
		"mapDir":     {upload.MapDir},
		"repository": {upload.Repository},
		"revision":   {upload.Revision},
	}
	if upload.Version != "" {
		query.Set("version", upload.Version)
	}
	req, err := c.newRequest(ctx, http.MethodPost, c.baseURL+"/api/source-maps", query, &body, "application/json")
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Encoding", "gzip")
	resp, err := c.http.Do(req)
	if err != nil {
		return nil, fmt.Errorf("upload request failed: %w", err)
	}
	if !success(resp.StatusCode) {
		text := readBodyText(resp)
		if resp.StatusCode == http.StatusUnauthorized && c.apiKey {
			return nil, errors.New("the API key (EVERR_API_KEY) is missing, invalid, or not authorized in this organization")
		}
		var answer struct {
			Error string `json:"error"`
		}
		if resp.StatusCode != http.StatusUnauthorized && json.Unmarshal([]byte(text), &answer) == nil && answer.Error != "" {
			return nil, errors.New(answer.Error)
		}
		return nil, httpStatusError(resp.StatusCode, boundedErrorBody(text), "upload")
	}
	var stored SourceMapStored
	if err := decodeJSON(resp, &stored, "failed to decode upload response"); err != nil {
		return nil, err
	}
	return &stored, nil
}
