// Proof fixture: three module levels, full_adder used twice inside adder2, adder2 used twice in top.
module full_adder(input a, input b, input cin, output sum, output cout);
  assign sum = a ^ b ^ cin;
  assign cout = (a & b) | (cin & (a ^ b));
endmodule

module adder2(input [1:0] a, input [1:0] b, input cin, output [1:0] sum, output cout);
  wire c0;
  full_adder u_lo(.a(a[0]), .b(b[0]), .cin(cin), .sum(sum[0]), .cout(c0));
  full_adder u_hi(.a(a[1]), .b(b[1]), .cin(c0), .sum(sum[1]), .cout(cout));
endmodule

module top(input clk, input en, input [3:0] a, input [3:0] b, output reg [3:0] q, output carry);
  wire c1;
  wire [3:0] s;
  adder2 u_low(.a(a[1:0]), .b(b[1:0]), .cin(1'b0), .sum(s[1:0]), .cout(c1));
  adder2 u_high(.a(a[3:2]), .b(b[3:2]), .cin(c1), .sum(s[3:2]), .cout(carry));
  always @(posedge clk) if (en) q <= s;
endmodule
