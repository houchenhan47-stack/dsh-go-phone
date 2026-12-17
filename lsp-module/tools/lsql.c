#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <dlfcn.h>

typedef struct sqlite3 sqlite3;
typedef struct sqlite3_stmt sqlite3_stmt;
static void *h;
static int (*open2)(const char*, sqlite3**, int, const char*);
static int (*close_)(sqlite3*);
static int (*exec_)(sqlite3*, const char*, void*, void*, char**);
static int (*prepare_)(sqlite3*, const char*, int, sqlite3_stmt**, const char**);
static int (*step_)(sqlite3_stmt*);
static const unsigned char* (*col_text_)(sqlite3_stmt*, int);
static int (*col_type_)(sqlite3_stmt*, int);
static int (*col_count_)(sqlite3_stmt*);
static const char* (*col_name_)(sqlite3_stmt*, int);
static int (*finalize_)(sqlite3_stmt*);
static const char* (*errmsg_)(sqlite3*);

int main(int argc, char **argv) {
    if (argc < 2) { fprintf(stderr, "usage: lsql <db> [sql]\n"); return 2; }
    h = dlopen("/system/lib64/libsqlite.so", RTLD_NOW);
    if (!h) { fprintf(stderr, "dlopen: %s\n", dlerror()); return 3; }
    open2 = dlsym(h, "sqlite3_open_v2");
    close_ = dlsym(h, "sqlite3_close");
    exec_ = dlsym(h, "sqlite3_exec");
    prepare_ = dlsym(h, "sqlite3_prepare_v2");
    step_ = dlsym(h, "sqlite3_step");
    col_text_ = dlsym(h, "sqlite3_column_text");
    col_type_ = dlsym(h, "sqlite3_column_type");
    col_count_ = dlsym(h, "sqlite3_column_count");
    col_name_ = dlsym(h, "sqlite3_column_name");
    finalize_ = dlsym(h, "sqlite3_finalize");
    errmsg_ = dlsym(h, "sqlite3_errmsg");
    if (!open2 || !prepare_ || !step_) { fprintf(stderr, "missing symbols\n"); return 4; }

    sqlite3 *db = NULL;
    int rc = open2(argv[1], &db, 2 /*RW*/, NULL);
    if (rc != 0) { fprintf(stderr, "open rc=%d %s\n", rc, db ? errmsg_(db) : ""); return 5; }
    const char *sql = argc > 2 ? argv[2] : "select name,sql from sqlite_master where type='table'";
    sqlite3_stmt *st = NULL;
    rc = prepare_(db, sql, -1, &st, NULL);
    if (rc != 0) { fprintf(stderr, "prepare rc=%d %s\n", rc, errmsg_(db)); return 6; }
    int n = col_count_(st);
    for (int i = 0; i < n; i++) printf("%s|", col_name_(st, i));
    printf("\n");
    while ((rc = step_(st)) == 100) {
        for (int i = 0; i < n; i++) {
            const unsigned char *v = col_text_(st, i);
            if (col_type_(st, i) == 5) printf("NULL|"); else printf("%s|", v ? (const char*)v : "");
        }
        printf("\n");
    }
    if (rc != 101) fprintf(stderr, "step rc=%d %s\n", rc, errmsg_(db));
    finalize_(st);
    close_(db);
    return 0;
}
