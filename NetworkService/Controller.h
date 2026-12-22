// Typed wrappers for libcurl's variadic C APIs, which Swift cannot call directly.
#pragma once
#include <curl/curl.h>
#include <arpa/inet.h>
#include <net/route.h>
#include <poll.h>
#include <stdlib.h>
#include <unistd.h>

// Query the kernel for the route to the verification address. RTM_GET is
// read-only. No IP packet is sent, including when the interface is changing.
static inline unsigned int routeIndexForIPv4(uint32_t address) {
    int fd = socket(PF_ROUTE, SOCK_RAW, AF_INET);
    if (fd < 0) return 0;
    struct {
        struct rt_msghdr header;
        struct sockaddr_in destination;
    } query = {0};
    query.header.rtm_msglen = sizeof(query);
    query.header.rtm_version = RTM_VERSION;
    query.header.rtm_type = RTM_GET;
    query.header.rtm_addrs = RTA_DST;
    query.header.rtm_seq = (int)arc4random();
    query.destination.sin_len = sizeof(query.destination);
    query.destination.sin_family = AF_INET;
    query.destination.sin_addr.s_addr = htonl(address);
    unsigned int index = 0;
    if (write(fd, &query, sizeof(query)) == sizeof(query)) {
        struct pollfd wait = { .fd = fd, .events = POLLIN };
        for (int i = 0; i < 8 && poll(&wait, 1, 10) > 0; i++) {
            struct rt_msghdr reply;
            if (recv(fd, &reply, sizeof(reply), MSG_DONTWAIT) != sizeof(reply) ||
                reply.rtm_version != RTM_VERSION || reply.rtm_type != RTM_GET ||
                reply.rtm_pid != getpid() || reply.rtm_seq != query.header.rtm_seq) continue;
            if (!reply.rtm_errno && (reply.rtm_flags & RTF_UP)) index = reply.rtm_index;
            break;
        }
    }
    close(fd);
    return index;
}

static inline CURL *controllerHandle(const char *socket, const char *url,
                                     struct curl_slist *headers, const char *method,
                                     const char *body, long timeoutMS,
                                     curl_write_callback write, void *context) {
    CURL *easy = curl_easy_init();
    if (!easy) return NULL;
    // Never fall back to TCP, proxies or redirects, including on setup errors.
    if (curl_easy_setopt(easy, CURLOPT_UNIX_SOCKET_PATH, socket) ||
        curl_easy_setopt(easy, CURLOPT_PROXY, "") ||
        curl_easy_setopt(easy, CURLOPT_PATH_AS_IS, 1L) ||
        curl_easy_setopt(easy, CURLOPT_URL, url) ||
        curl_easy_setopt(easy, CURLOPT_HTTPHEADER, headers) ||
        curl_easy_setopt(easy, CURLOPT_NOSIGNAL, 1L) ||
        curl_easy_setopt(easy, CURLOPT_CONNECTTIMEOUT_MS, 1000L) ||
        curl_easy_setopt(easy, CURLOPT_TIMEOUT_MS, timeoutMS) ||
        curl_easy_setopt(easy, CURLOPT_CUSTOMREQUEST, method) ||
        (body && curl_easy_setopt(easy, CURLOPT_COPYPOSTFIELDS, body)) ||
        curl_easy_setopt(easy, CURLOPT_WRITEFUNCTION, write) ||
        curl_easy_setopt(easy, CURLOPT_WRITEDATA, context)) {
        curl_easy_cleanup(easy);
        return NULL;
    }
    return easy;
}

static inline long controllerHTTPStatus(CURL *easy) {
    long status = 0;
    curl_easy_getinfo(easy, CURLINFO_RESPONSE_CODE, &status);
    return status;
}

static inline CURL *controllerCompleted(CURLM *multi, int *code) {
    int remaining;
    CURLMsg *msg;
    while ((msg = curl_multi_info_read(multi, &remaining))) {
        if (msg->msg == CURLMSG_DONE) {
            *code = msg->data.result;
            return msg->easy_handle;
        }
    }
    return NULL;
}
