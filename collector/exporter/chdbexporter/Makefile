include ../../Makefile.Common
UNAME_S ?= $(shell uname -s)
UNAME_M ?= $(shell uname -m)
REPO_ROOT := $(shell git rev-parse --show-toplevel)

CHDB_RELEASE_VERSION ?= v26.11.1
CHDB_CACHE_DIR ?= $(REPO_ROOT)/target/chdb

ifeq ($(UNAME_S),Darwin)
ifeq ($(UNAME_M),arm64)
CHDB_LIB_ASSET_NAME ?= macos-arm64-libchdb.tar.gz
CHDB_LIB_ARCHIVE_SHA256 ?= c0a4df14c10369ce86b5e58f6b9cfade30b155cea6908cc7556c2a73ef18cd08
CHDB_EXTRACT_DIR ?= $(CHDB_CACHE_DIR)/$(CHDB_RELEASE_VERSION)-extract
endif
endif

ifeq ($(UNAME_S),Linux)
ifeq ($(UNAME_M),x86_64)
CHDB_LIB_ASSET_NAME ?= linux-x86_64-libchdb.tar.gz
CHDB_LIB_ARCHIVE_SHA256 ?= 210f34d85596f8580176bee4c58b688e05d9389d87eb51f4ff94ae08294c65a7
CHDB_EXTRACT_DIR ?= $(CHDB_CACHE_DIR)/$(CHDB_RELEASE_VERSION)-linux-x86_64
endif
ifeq ($(UNAME_M),aarch64)
CHDB_LIB_ASSET_NAME ?= linux-aarch64-libchdb.tar.gz
CHDB_LIB_ARCHIVE_SHA256 ?= 86a618b092036ceca5f41b2bfdb6b38253ab2d704a1dd577a3cbb351a0256698
CHDB_EXTRACT_DIR ?= $(CHDB_CACHE_DIR)/$(CHDB_RELEASE_VERSION)-linux-aarch64
endif
endif

ifneq ($(strip $(CHDB_LIB_ASSET_NAME)),)
CHDB_TEST_LIB := $(CHDB_EXTRACT_DIR)/libchdb.so
TEST_PREP = ../../internal/localgateway/chdb/ensure-libchdb.sh "$(CHDB_RELEASE_VERSION)" "$(CHDB_LIB_ASSET_NAME)" "$(CHDB_LIB_ARCHIVE_SHA256)" "$(CHDB_CACHE_DIR)" "$(CHDB_EXTRACT_DIR)"
TEST_ENV = CHDB_LIB_PATH="$(CHDB_TEST_LIB)"
endif
